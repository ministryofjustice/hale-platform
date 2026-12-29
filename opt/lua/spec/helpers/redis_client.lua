-- ============================================================================
-- Minimal Redis client for specs that need a real Redis (not for production).
-- ============================================================================
-- Speaks RESP over luasocket and mirrors the subset of the resty.redis API the
-- firewall uses (get, del, eval, evalsha, script), plus cmd() for anything
-- else. Missing keys come back as nil rather than ngx.null.
--
-- Connection: REDIS_HOST (default "redis"), REDIS_PORT (default 6379),
-- FIREWALL_DB (default 0) - set to 1 by `make test-firewall` and CI so test
-- data never lands in the live firewall db.
--
-- USAGE:
--   local connect = require "spec.helpers.redis_client"
--   local red = connect()
--   red:cmd("SET", "k", "v")
--   red:close()
-- ============================================================================

return function()
    local socket = require "socket"
    local redis_host = os.getenv("REDIS_HOST") or "redis"
    local redis_port = tonumber(os.getenv("REDIS_PORT")) or 6379

    local client = {}
    local tcp = socket.tcp()
    tcp:settimeout(5)

    local ok, err = tcp:connect(redis_host, redis_port)
    if not ok then
        error("Failed to connect to Redis at " .. redis_host .. ":" .. redis_port .. ": " .. (err or "unknown"))
    end

    local function parse_response()
        local line = tcp:receive("*l")
        if not line then return nil, "no response" end

        local prefix = line:sub(1, 1)
        local data = line:sub(2)

        if prefix == "+" then
            return data
        elseif prefix == "-" then
            return nil, data
        elseif prefix == ":" then
            return tonumber(data)
        elseif prefix == "$" then
            local len = tonumber(data)
            if len == -1 then return nil end
            local bulk = tcp:receive(len)
            tcp:receive(2)  -- consume \r\n
            return bulk
        elseif prefix == "*" then
            local count = tonumber(data)
            if count == -1 then return nil end
            local arr = {}
            for i = 1, count do
                arr[i] = parse_response()
            end
            return arr
        end
        return nil, "unknown response type: " .. prefix
    end

    local function send(args)
        local parts = { "*" .. #args .. "\r\n" }
        for _, arg in ipairs(args) do
            arg = tostring(arg)
            parts[#parts + 1] = "$" .. #arg .. "\r\n" .. arg .. "\r\n"
        end
        tcp:send(table.concat(parts))
        return parse_response()
    end

    function client:cmd(...)                   return send({ ... }) end
    function client:get(key)                   return send({ "GET", key }) end
    function client:del(...)                   return send({ "DEL", ... }) end
    function client:script(subcmd, ...)        return send({ "SCRIPT", subcmd, ... }) end
    function client:eval(script, nkeys, ...)   return send({ "EVAL", script, nkeys, ... }) end
    function client:evalsha(sha, nkeys, ...)   return send({ "EVALSHA", sha, nkeys, ... }) end
    function client:close()                    tcp:close() end

    local redis_db = tonumber(os.getenv("FIREWALL_DB")) or 0
    if redis_db ~= 0 then
        local res, sel_err = client:cmd("SELECT", redis_db)
        if res ~= "OK" then
            error("Redis SELECT " .. redis_db .. " failed: " .. tostring(sel_err or res))
        end
    end

    return client
end
