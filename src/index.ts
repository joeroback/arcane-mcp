#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DEFAULT_MAX_RESPONSE_BYTES } from './client.js';
import { createServer, VERSION } from './server.js';

const HELP = `arcane-mcp ${VERSION} - MCP server for the Arcane Docker manager

Configuration (environment variables):
  ARCANE_URL             Address of Arcane, for example http://192.168.1.10:3552   (required)
  ARCANE_API_KEY         An Arcane API key, created in Arcane's web UI             (required)
  ARCANE_ENVIRONMENT_ID  Environment used when a call names none                    (default "0")
  ARCANE_READ_ONLY       "true" offers only the tools that read                     (default "false")
  ARCANE_MAX_RESPONSE_BYTES  Largest answer of Arcane that is read                (default ${DEFAULT_MAX_RESPONSE_BYTES})

The server speaks MCP over stdio; start it from an MCP client such as Claude.`;

const argument = process.argv[2];
if (argument === '--help' || argument === '-h') {
  console.log(HELP);
  process.exit(0);
}
if (argument === '--version' || argument === '-v') {
  console.log(VERSION);
  process.exit(0);
}

const url = process.env.ARCANE_URL;
const apiKey = process.env.ARCANE_API_KEY;
if (!url || !apiKey) {
  console.error(`arcane-mcp: ARCANE_URL and ARCANE_API_KEY must be set.\n\n${HELP}`);
  process.exit(1);
}

const limit = process.env.ARCANE_MAX_RESPONSE_BYTES;
if (limit && !/^[1-9]\d*$/.test(limit)) {
  console.error('arcane-mcp: ARCANE_MAX_RESPONSE_BYTES must be a positive whole number of bytes.');
  process.exit(1);
}

const server = createServer({
  url,
  apiKey,
  defaultEnvironment: process.env.ARCANE_ENVIRONMENT_ID || '0',
  readOnly: process.env.ARCANE_READ_ONLY === 'true',
  maxResponseBytes: limit ? Number(limit) : undefined,
});
await server.connect(new StdioServerTransport());
console.error(`arcane-mcp ${VERSION} connected to ${url}`);
