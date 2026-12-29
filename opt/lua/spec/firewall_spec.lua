-- ============================================================================
-- firewall.req()/res(): request scoring against a real Redis.
-- ============================================================================
-- With the rules
--   req-base     cost 1  match {}                  every request
--   req-uncached cost 9  match {"cached":false}    PHP had to render it
-- an uncached request scores 1 + 9 = 10 and a page-cache HIT scores 1. Both
-- are req-phase rules, so they are summed and charged to the per-IP GCRA
-- bucket in a single EVALSHA - one Redis write per request.
--
-- `ngx` is mocked; Redis is real (REDIS_HOST / FIREWALL_DB, see
-- spec/helpers/redis_client.lua). The client handed to the firewall is
-- wrapped to count the commands it sends.
-- ============================================================================

package.path = "./?.lua;./?/init.lua;" .. package.path

local connect  = require "spec.helpers.redis_client"
local defaults = require "firewall.defaults"

local IP      = "203.0.113.7"
local TAT_KEY = defaults.GCRA_KEY_PREFIX .. IP
local EI      = defaults.GCRA.emission_interval
local RULES   = [=[[
    {"name":"req-base",     "phase":"req", "cost":1, "match":{}},
    {"name":"req-uncached", "phase":"req", "cost":9, "match":{"cached":false}}
]]=]

-- Commands that can mutate Redis. A script counts: GCRA's EVALSHA is the write.
local WRITE_COMMANDS = { eval = true, evalsha = true, del = true, cmd = true }

local function counting(real)
    local log = { calls = 0, writes = {} }
    local proxy = setmetatable({}, { __index = function(_, name)
        local fn = real[name]
        if type(fn) ~= "function" then return fn end
        return function(_, ...)
            log.calls = log.calls + 1
            if WRITE_COMMANDS[name] then table.insert(log.writes, name) end
            return fn(real, ...)
        end
    end })
    return proxy, log
end

local function new_shared_dict()
    local data = {}
    return {
        get       = function(_, k) return data[k] end,
        set       = function(_, k, v) data[k] = v; return true end,
        delete    = function(_, k) data[k] = nil end,
        flush_all = function() data = {} end,
    }
end

local function new_ngx()
    return {
        null = setmetatable({}, { __tostring = function() return "ngx.null" end }),
        DEBUG = 8, INFO = 7, NOTICE = 6, WARN = 5, ERR = 4,
        HTTP_OK = 200, HTTP_FORBIDDEN = 403, HTTP_TOO_MANY_REQUESTS = 429,
        log = function() end,
        now = function() return os.time() end,
        ctx = {},
        status = 200,
        var = {
            remote_addr     = IP,
            request_uri     = "/news/",
            uri             = "/index.php",
            http_user_agent = "Mozilla/5.0",
            request_method  = "GET",
        },
        shared = {
            firewall_cache    = new_shared_dict(),
            firewall_rc_cache = new_shared_dict(),
        },
        re = {
            match = function(subject, pattern)
                return subject:find(pattern) and {} or nil
            end,
        },
        exit = function(code) error({ ngx_exit = code }, 0) end,
        timer = {
            at = function(_, fn, ...) fn(false, ...); return true end,
        },
        worker = { id = function() return 0 end },
    }
end

describe("firewall request scoring (base 1 + uncached 9, one Redis write)", function()
    local saved_ngx, firewall, admin, red, log, started_ms

    local function redis_now_ms()
        local t = admin:cmd("TIME")
        return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
    end

    -- Milliseconds the request added to the bucket, measured from just before
    -- req() ran; the script's own clock read lands a few ms later at most.
    local function bucket_fill_ms()
        return tonumber(admin:get(TAT_KEY)) - started_ms
    end

    local function assert_charged(cost)
        local fill = bucket_fill_ms()
        assert.is_true(fill >= cost * EI and fill < cost * EI + 50,
            "expected ~" .. (cost * EI) .. "ms of bucket fill, got " .. fill)
    end

    local function clear_ip_keys()
        admin:del(TAT_KEY, TAT_KEY .. ":breakdown",
                  defaults.ALLOW_KEY_PREFIX .. IP, defaults.BLOCK_KEY_PREFIX .. IP)
    end

    before_each(function()
        saved_ngx = _G.ngx
        _G.ngx = new_ngx()

        admin = connect()
        clear_ip_keys()
        admin:del("firewall:config")
        admin:cmd("SET", "firewall:rules", RULES)

        red, log = counting(connect())
        package.loaded["firewall"]       = nil
        package.loaded["firewall.cache"] = nil
        package.loaded["firewall.gcra"]  = nil
        package.loaded["firewall.redis"] = {
            config  = {},
            connect = function() return red end,
            release = function() end,
        }
        firewall = require "firewall"
        started_ms = redis_now_ms()
    end)

    after_each(function()
        if admin then
            clear_ip_keys()
            admin:del("firewall:rules")
            admin:close()
        end
        if red then red:close() end
        admin, red = nil, nil
        _G.ngx = saved_ngx
        package.loaded["firewall"]       = nil
        package.loaded["firewall.cache"] = nil
        package.loaded["firewall.gcra"]  = nil
        package.loaded["firewall.redis"] = nil
    end)

    it("scores an uncached request 1 + 9 = 10", function()
        firewall.req({ cached = false })

        assert.equals("10", ngx.var.firewall_info)
        assert_charged(10)
    end)

    it("scores a page-cache HIT at the base cost of 1", function()
        firewall.req({ cached = true })

        assert.equals("1", ngx.var.firewall_info)
        assert_charged(1)
    end)

    it("makes exactly one Redis write, touching only the bucket key", function()
        firewall.req({ cached = false })

        assert.same({ "evalsha" }, log.writes)
        assert.same({ TAT_KEY }, admin:cmd("KEYS", "*" .. IP .. "*"))
    end)

    it("makes no response-phase write when no response rules match", function()
        firewall.req({ cached = false })
        firewall.res()

        assert.same({ "evalsha" }, log.writes)
        assert_charged(10)
    end)

    it("treats a request with no page-cache answer as uncached", function()
        firewall.req()

        assert.equals("10", ngx.var.firewall_info)
        assert.equals(1, #log.writes)
    end)

    it("asks a lazy page-cache lookup once and prices its answer", function()
        local calls = 0
        firewall.req({ cached = function() calls = calls + 1; return true end })

        assert.equals(1, calls)
        assert.equals("1", ngx.var.firewall_info)
        assert.equals(1, #log.writes)
    end)

    it("fails open to uncached when the lookup errors", function()
        firewall.req({ cached = function() error("pagecache redis down") end })

        assert.equals("10", ngx.var.firewall_info)
        assert.equals(1, #log.writes)
    end)

    it("skips the lookup and all Redis I/O for an IP already blocked", function()
        ngx.shared.firewall_cache:set(defaults.BLOCKED_CACHE_PREFIX .. IP, "enforce")
        local calls = 0

        local ok, err = pcall(firewall.req, { cached = function() calls = calls + 1; return false end })

        assert.is_false(ok)
        assert.same({ ngx_exit = 429 }, err)
        assert.equals(0, calls)
        assert.equals(0, log.calls)
        assert.is_nil(admin:get(TAT_KEY))
    end)
end)
