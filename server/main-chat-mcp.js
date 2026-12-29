#!/usr/bin/env node
// Stdio MCP server that gives the main chat's agent its tools (main-chat-tools.js).
import { serveRemoteTools } from './tools-client.js';
import { TOOLS } from './main-chat-tools.js';

serveRemoteTools({ name: 'sketchpad-chats', tools: TOOLS });
