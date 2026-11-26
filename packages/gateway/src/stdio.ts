#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { bindingSchema } from '@radar/contracts';
import { JsonlEventStore } from '@radar/core';
import { callTool, toolInputs, type Tool } from './index.js';

const directory = process.env.RADAR_WORKSPACE_DIR;
if (!directory) throw new Error('RADAR_WORKSPACE_DIR required');
const binding = bindingSchema.parse(JSON.parse(process.env.RADAR_BINDING ?? 'null'));
const descriptions: Record<Tool,string> = {
  submit_evidence:'本地追加操作。持久保存候选证据，返回待核验回执。',
  report_gap:'本地追加操作。记录研究缺口及建议的下一轮动作。',
  request_finish:'本地追加操作。登记完成申请，阶段由编排器推进。',
  read_evidence:'本地只读操作。按 ID 读取当前工作区和运行内已提交的证据。',
};
const server = new Server({name:'radar-submission-gateway',version:'0.1.0'},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools:Object.entries(toolInputs).map(([name,schema]) => ({name,description:descriptions[name as Tool],
    inputSchema:z.toJSONSchema(schema,{target:'draft-7'}) as McpTool['inputSchema'],
    annotations:{readOnlyHint:name === 'read_evidence',destructiveHint:false,openWorldHint:false}})),
}));
server.setRequestHandler(CallToolRequestSchema, async ({params}) => {
  try {
    if (!Object.hasOwn(toolInputs,params.name)) throw new Error('Unknown tool');
    // Take the workspace writer lock only for one synchronous local transaction.
    const store = JsonlEventStore.open(directory);
    try {
      const result = callTool(store,binding,params.name as Tool,params.arguments);
      return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
    } finally { store.close(); }
  } catch (error) {
    const message = error instanceof z.ZodError ? 'Invalid tool arguments or event schema' :
      error instanceof Error ? error.message : 'Submission failed';
    return {isError:true,content:[{type:'text',text:message}]};
  }
});
await server.connect(new StdioServerTransport());
