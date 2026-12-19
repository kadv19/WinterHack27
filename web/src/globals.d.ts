// Shared fixtures reference process.env (Node-style). Declare for TS when compiling web.
declare var process: { env?: Record<string, string | undefined> };
