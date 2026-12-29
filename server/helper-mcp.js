#!/usr/bin/env node
// Stdio MCP server that lets an ordinary chat's agent start and follow helper chats.
import { serveRemoteTools } from './tools-client.js';
import { HELPER_SERVER, TOOLS } from './helper-tools.js';

serveRemoteTools({ name: HELPER_SERVER, tools: TOOLS });
