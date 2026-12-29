-- ============================================================================
-- pagecache.lookup() / fetch(): the firewall asks lookup() first to price the
-- request, then fetch() serves the HIT from the same answer - one Redis GET.
-- ============================================================================

package.path = "./?.lua;./?/init.lua;" .. package.path

describe("pagecache lookup then fetch", function()
    local saved_ngx, saved_getenv, pagecache, red, served, exited

    local function load_pagecache(content)
        red = { gets = 0 }
        function red:mget() return { ngx.null, ngx.null } end
        function red:get()
            self.gets = self.gets + 1
            return content or ngx.null
        end
        function red:time() return { "1700000000", "0" } end

        package.loaded["pagecache"] = nil
        package.loaded["pagecache.redis"] = {
            connect = function() return red end,
            release = function() end,
        }
        pagecache = require "pagecache"
    end

    before_each(function()
        saved_ngx, saved_getenv = _G.ngx, os.getenv
        served, exited = nil, nil
        os.getenv = function(name) -- luacheck: ignore 122 (module reads PAGECACHE_ENABLED at load)
            if name == "PAGECACHE_ENABLED" then return "true" end
            return saved_getenv(name)
        end
        _G.ngx = {
            null   = setmetatable({}, { __tostring = function() return "ngx.null" end }),
            WARN = 5, ERR = 4, HTTP_OK = 200,
            log    = function() end,
            now    = function() return 1700000000 end,
            ctx    = {},
            header = {},
            var    = { host = "example.test", request_uri = "/news/" },
            req    = { get_method = function() return "GET" end },
            print  = function(body) served = body end,
            exit   = function(code) exited = code end,
        }
    end)

    after_each(function()
        _G.ngx, os.getenv = saved_ngx, saved_getenv -- luacheck: ignore 122
        package.loaded["pagecache"] = nil
        package.loaded["pagecache.redis"] = nil
    end)

    it("serves a HIT found by lookup() without a second Redis GET", function()
        load_pagecache("PC2\nContent-Type: text/html\n\n<p>cached</p>")

        assert.is_true(pagecache.lookup())
        pagecache.fetch()

        assert.equals(1, red.gets)
        assert.equals("<p>cached</p>", served)
        assert.equals(200, exited)
        assert.equals("hit", ngx.var.pagecache_status)
    end)

    it("flags a MISS for storing and serves nothing", function()
        load_pagecache(nil)

        assert.is_false(pagecache.lookup())
        pagecache.fetch()

        assert.equals(1, red.gets)
        assert.is_nil(served)
        assert.is_true(ngx.ctx.pc_store)
        assert.equals("miss", ngx.var.pagecache_status)
    end)

    -- The path taken whenever firewall.req() returns before pricing the
    -- request (disabled, allowlisted, mode off, Redis down).
    it("serves a HIT from fetch() alone when nothing called lookup() first", function()
        load_pagecache("PC2\nContent-Type: text/html\n\n<p>cached</p>")

        pagecache.fetch()

        assert.equals(1, red.gets)
        assert.equals("<p>cached</p>", served)
        assert.equals(200, exited)
    end)
end)
