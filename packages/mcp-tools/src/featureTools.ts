import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { AutessaClient } from '@autessa/core';
import { Agents } from '@autessa/agents';
import { AutessaCards, cardTools, type CardTool, type CardToolsOptions } from '@autessa/cards';
import { Synth, type CreateJobOptions, type GenerateOptions } from '@autessa/synth';

/** A tool this server answers itself, with the agents or synth package. */
export interface FeatureTool {
  definition: Tool;
  run(args: Record<string, unknown>, ctx: FeatureContext): Promise<unknown>;
}

export interface FeatureContext {
  agents: Agents;
  synth: Synth;
  /** The Agent Cards tools, bound to this client. */
  cards: ReadonlyMap<string, CardTool>;
}

/**
 * How long `check_payment_request` waits for a decision by default. MCP clients commonly give a tool call
 * about 60 s, so it answers before that and tells the model to check again.
 */
export const MCP_CHECK_WAIT_SECONDS = 45;

export function featureContext(client: AutessaClient, cardOptions: CardToolsOptions = {}): FeatureContext {
  const cards = cardTools(new AutessaCards(client), { checkWaitSeconds: MCP_CHECK_WAIT_SECONDS, ...cardOptions });
  return { agents: new Agents(client), synth: new Synth(client), cards: new Map(cards.map((t) => [t.name, t])) };
}

/** Thrown for bad tool arguments; reported to the caller as a tool error. */
export class ArgumentError extends Error {}

function str(args: Record<string, unknown>, name: string): string {
  const v = args[name];
  if (typeof v !== 'string' || !v.trim()) throw new ArgumentError(`"${name}" is required and must be a non-empty string.`);
  return v;
}

function optStr(args: Record<string, unknown>, name: string): string | undefined {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ArgumentError(`"${name}" must be a string.`);
  return v;
}

function optInt(args: Record<string, unknown>, name: string): number | undefined {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new ArgumentError(`"${name}" must be a whole number.`);
  return v;
}

function optArray<T>(args: Record<string, unknown>, name: string): T[] | undefined {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new ArgumentError(`"${name}" must be an array.`);
  return v as T[];
}

const S = { type: 'string' } as const;
const conversationProps = {
  agentId: { ...S, description: 'The agent the conversation belongs to.' },
  conversationId: { ...S, description: 'From agent_start_conversation.' },
};
const columnsProp = {
  type: 'array',
  description: 'Columns to fill, as synth_propose_schema returns them in schema.columnDefinitions.',
  items: { type: 'object' },
};
const examplesProp = { type: 'array', description: 'A few example rows.', items: { type: 'object' } };
const generationProps = {
  description: { ...S, description: 'What the data is, in plain words.' },
  columns: columnsProp,
  rowCount: { type: 'integer', minimum: 1, description: 'How many rows.' },
  examples: examplesProp,
};

function generation(args: Record<string, unknown>): GenerateOptions {
  const description = optStr(args, 'description');
  const columns = optArray<NonNullable<GenerateOptions['columns']>[number]>(args, 'columns');
  const rowCount = optInt(args, 'rowCount');
  const examples = optArray<Record<string, unknown>>(args, 'examples');
  if (description === undefined && !columns) throw new ArgumentError('Give a "description", "columns", or both.');
  return {
    ...(description !== undefined ? { description } : {}),
    ...(columns ? { columns } : {}),
    ...(rowCount !== undefined ? { rowCount } : {}),
    ...(examples ? { examples } : {}),
  };
}

function tool(name: string, title: string, description: string, properties: Record<string, object>, required: string[], readOnly: boolean): Tool {
  return {
    name,
    title,
    description,
    inputSchema: { type: 'object', properties, required },
    annotations: { title, readOnlyHint: readOnly, openWorldHint: true },
  };
}

/** Tools for talking to your deployed Autessa agents. */
export const AGENT_TOOLS: FeatureTool[] = [
  {
    definition: tool(
      'agent_start_conversation',
      'Start an agent conversation',
      'Start a conversation with a deployed Autessa agent and send the first message. Returns the conversationId and the agent\'s reply.',
      {
        agentId: { ...S, description: 'The deployed agent\'s id.' },
        message: { ...S, description: 'The first message.' },
        externalId: { ...S, description: 'Your own id for the conversation (optional).' },
      },
      ['agentId', 'message'],
      false,
    ),
    async run(args, { agents }) {
      const agentId = str(args, 'agentId');
      const externalId = optStr(args, 'externalId');
      const r = await agents.start({ agentId, message: str(args, 'message'), ...(externalId !== undefined ? { externalId } : {}) });
      return { agentId, conversationId: r.conversationId, reply: r.reply, ...(r.agentName ? { agentName: r.agentName } : {}) };
    },
  },
  {
    definition: tool(
      'agent_send_message',
      'Send a message to an agent',
      'Send the next message in an agent conversation. Returns the agent\'s reply.',
      { ...conversationProps, message: { ...S, description: 'The message.' } },
      ['agentId', 'conversationId', 'message'],
      false,
    ),
    async run(args, { agents }) {
      const conversationId = str(args, 'conversationId');
      const r = await agents.send(conversationId, str(args, 'message'), {}, str(args, 'agentId'));
      return { conversationId, reply: r.reply };
    },
  },
  {
    definition: tool(
      'agent_conversation_status',
      'Agent conversation status',
      'Check whether an agent conversation is IN_PROGRESS, CLOSED or NOT_FOUND.',
      conversationProps,
      ['agentId', 'conversationId'],
      true,
    ),
    async run(args, { agents }) {
      const conversationId = str(args, 'conversationId');
      return { conversationId, status: await agents.status(conversationId, str(args, 'agentId')) };
    },
  },
  {
    definition: tool('agent_close_conversation', 'Close an agent conversation', 'End an agent conversation.', conversationProps, ['agentId', 'conversationId'], false),
    async run(args, { agents }) {
      const conversationId = str(args, 'conversationId');
      await agents.close(conversationId, str(args, 'agentId'));
      return { conversationId, closed: true };
    },
  },
];

/** Tools for making synthetic data. */
export const SYNTH_TOOLS: FeatureTool[] = [
  {
    definition: tool(
      'synth_propose_schema',
      'Propose a data schema',
      'Suggest columns for synthetic data you describe in plain words. Pass the result\'s schema.columnDefinitions to synth_generate or synth_create_job.',
      { description: { ...S, description: 'What the data is, for example "support tickets for a bike shop".' }, examples: examplesProp },
      ['description'],
      true,
    ),
    async run(args, { synth }) {
      const examples = optArray<Record<string, unknown>>(args, 'examples');
      return synth.proposeSchema({ description: str(args, 'description'), ...(examples ? { examples } : {}) });
    },
  },
  {
    definition: tool(
      'synth_generate',
      'Generate synthetic rows',
      'Generate a small set of synthetic rows and return them right away. For large sets use synth_create_job.',
      generationProps,
      [],
      false,
    ),
    run(args, { synth }) {
      return synth.generate(generation(args));
    },
  },
  {
    definition: tool(
      'synth_create_job',
      'Start a synthetic data job',
      'Start a background job for a larger synthetic dataset. Returns the jobId; check it with synth_job_status.',
      {
        ...generationProps,
        name: { ...S, description: 'A name for the job.' },
        targetType: {
          ...S,
          enum: ['DATASET_FILE', 'EXISTING_TABLE'],
          description: 'DATASET_FILE (the default) builds a downloadable file; with only a description, its columns are proposed first. EXISTING_TABLE writes into the AutessaDB table in tableId and fills its columns.',
        },
        tableId: { ...S, description: 'An existing table to write into (TABLE jobs).' },
        fileFormat: { ...S, enum: ['JSONL', 'CSV'], description: 'The file format for DATASET_FILE jobs: JSONL (the default) or CSV.' },
        writeMode: { ...S, enum: ['REVIEW', 'DIRECT'], description: 'REVIEW waits for each batch to be approved; DIRECT writes as it goes.' },
      },
      [],
      false,
    ),
    async run(args, { synth }) {
      const opts: CreateJobOptions = { ...generation(args) };
      for (const k of ['name', 'targetType', 'tableId', 'fileFormat', 'writeMode'] as const) {
        const v = optStr(args, k);
        if (v !== undefined) opts[k] = v;
      }
      return { jobId: await synth.createJob(opts) };
    },
  },
  {
    definition: tool('synth_job_status', 'Synthetic data job status', 'Read a synthetic data job: its status and progress.', { jobId: S }, ['jobId'], true),
    run(args, { synth }) {
      return synth.getJob(str(args, 'jobId'));
    },
  },
  {
    definition: tool(
      'synth_preview',
      'Preview synthetic rows',
      'Show the rows of one batch of a synthetic data job, as staged for review.',
      { jobId: S, batchIndex: { type: 'integer', minimum: 0, description: 'Which batch. Default: the next one to review.' } },
      ['jobId'],
      true,
    ),
    run(args, { synth }) {
      const batchIndex = optInt(args, 'batchIndex');
      return synth.preview(str(args, 'jobId'), batchIndex !== undefined ? { batchIndex } : {});
    },
  },
  {
    definition: tool(
      'synth_export',
      'Export synthetic data',
      'Get a download link for a finished FILE job\'s dataset.',
      { jobId: S, format: { ...S, description: 'Optional format, for example CSV or JSONL. The job\'s own file format is the default.' } },
      ['jobId'],
      true,
    ),
    run(args, { synth }) {
      const format = optStr(args, 'format');
      return synth.export(str(args, 'jobId'), format !== undefined ? { format } : {});
    },
  },
];

/**
 * Agent Cards tools: ask to pay (a purchase, a subscription or a bill), check the decision, cancel, and see
 * cards, balances and vendors. Every answer is short text built from masked summaries: no tool returns a
 * card number. The definitions are read from a client that never sends a request; calls run on the
 * server's own client.
 */
export const CARD_TOOLS: FeatureTool[] = cardTools(new AutessaCards(new AutessaClient({ apiKey: '' }))).map((t) => ({
  definition: tool(t.name, t.title, t.description, t.inputSchema.properties as Record<string, object>, t.inputSchema.required, t.readOnly),
  run(args: Record<string, unknown>, { cards }: FeatureContext) {
    const bound = cards.get(t.name);
    if (!bound) throw new ArgumentError(`Tool "${t.name}" is not available.`);
    return bound.run(args);
  },
}));
