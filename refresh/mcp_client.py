"""Minimal MCP (streamable HTTP) client for Composio Connect."""
import json, os, urllib.request

URL = "https://connect.composio.dev/mcp"

class MCP:
    def __init__(self, key):
        self.key, self.sid, self.n = key, None, 0

    def _post(self, payload):
        h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
             "x-consumer-api-key": self.key}
        if self.sid: h["mcp-session-id"] = self.sid
        req = urllib.request.Request(URL, data=json.dumps(payload).encode(), headers=h, method="POST")
        with urllib.request.urlopen(req, timeout=900) as r:
            self.sid = r.headers.get("mcp-session-id") or self.sid
            body = r.read().decode("utf-8", "replace")
            ct = r.headers.get("content-type", "")
        if not body.strip(): return None
        if "event-stream" in ct:
            last = None
            for line in body.splitlines():
                if line.startswith("data:"):
                    try: last = json.loads(line[5:].strip())
                    except Exception: pass
            return last
        return json.loads(body)

    def start(self):
        self.n += 1
        r = self._post({"jsonrpc": "2.0", "id": self.n, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": "creative-board-refresh", "version": "1.0"}}})
        self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})
        return r

    def call(self, name, args):
        self.n += 1
        r = self._post({"jsonrpc": "2.0", "id": self.n, "method": "tools/call",
                        "params": {"name": name, "arguments": args}})
        if r is None or "error" in r: raise RuntimeError(f"MCP error: {r}")
        res = r["result"]
        text = "".join(c.get("text", "") for c in res.get("content", []) if c.get("type") == "text")
        return res, text

    def tools(self):
        self.n += 1
        return self._post({"jsonrpc": "2.0", "id": self.n, "method": "tools/list", "params": {}})
