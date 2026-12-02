// Built by Hari - MIT License
'use strict';
// Where the local Ollama listens. ONE helper for the Game Mode unload (gamemode.js) and the "Local AI engine" ready row (ready.js), so they
// always look at the same place: HARIAI_OLLAMA_HOST, then OLLAMA_HOST, then 127.0.0.1:11434. 0.0.0.0 (listen on every interface) means this
// PC. Anything that is not this PC is refused (null): PC Manager never talks to an AI engine on another machine.
const DEFAULT_PORT = 11434;
const LOCAL = new Set(['', '127.0.0.1', 'localhost', '::1', '0.0.0.0', '::']);

/** Parses one host value ("host", "host:port", ":port", "http://host:port", "[::1]:port"). Returns { host, port } for this PC, else null. */
function parse(value) {
  let v = String(value || '').trim();
  if (!v) return { host: '127.0.0.1', port: DEFAULT_PORT };
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/.*$/, '');
  let host = v, port = DEFAULT_PORT;
  const m = /^\[([^\]]*)\](?::(\d+))?$/.exec(v) || /^([^:]*)(?::(\d+))$/.exec(v);
  if (m) { host = m[1]; if (m[2] !== undefined) port = +m[2]; }
  else if (/:.*:/.test(v)) host = v;                         // a bare IPv6 address without a port
  host = host.toLowerCase();
  if (!(port > 0 && port < 65536)) return null;
  if (!LOCAL.has(host)) return null;                         // remote host: refused
  return { host: host === '::1' ? '::1' : '127.0.0.1', port };
}

/** The endpoint from the environment, or null when it points at another machine (refused). */
function resolve(env = process.env) {
  const v = [env.HARIAI_OLLAMA_HOST, env.OLLAMA_HOST].find((x) => typeof x === 'string' && x.trim());
  return parse(v);
}

module.exports = { resolve, parse, DEFAULT_PORT };
