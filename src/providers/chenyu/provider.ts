import { randomUUID } from 'node:crypto';
import type { FilesV4, JSONValue } from '@ai-sdk/provider';
import { definedHeaders, normalizeProviderConfig, uploadBlob } from '../shared/http.ts';
import { extractOutputValues } from '../shared/output.ts';
import { createHttpProvider } from '../shared/provider.ts';
import type { CommonProviderOptions } from '../shared/types.ts';

const providerId = 'chenyu';
const defaultBaseURL = 'https://www.chenyu.cn/api/open/v2';

type ChenyuConnectionOptions = CommonProviderOptions & { apiKey: string };
export type ChenyuWorkflow = {
  id: string;
  revisionId?: string;
  outputType: 'image' | 'video';
  outputNames: readonly string[];
  outputOrigins?: readonly string[];
  acceptExternalCostRisk?: boolean;
  waitForSettlement?: boolean;
};
export type ChenyuProviderOptions = ChenyuConnectionOptions & { workflow: ChenyuWorkflow };

export function getChenyuWorkflowInfo(workflowId: string, options: ChenyuConnectionOptions, signal?: AbortSignal) {
  const query = new URLSearchParams({ workflow_id: workflowId });
  return createClient(options).request(`workflow/market/info?${query}`, 'workflow info', { signal });
}

export function createChenyuProvider(options: ChenyuProviderOptions) {
  const workflow = { ...options.workflow, outputNames: [...options.workflow.outputNames] };
  if (!workflow.id.trim() || (workflow.revisionId !== undefined && !workflow.revisionId.trim()) || !workflow.outputNames.length || workflow.outputNames.some(name => !name.trim())) {
    throw new Error('Chenyu requires a workflow ID, named outputs and a non-empty revision ID if provided');
  }
  const client = createClient(options);
  const outputOrigins = new Set([new URL(client.baseURL).origin, ...(workflow.outputOrigins ?? []).map(origin => new URL(origin).origin)]);

  const allowsOutputUrl = (value: string) => {
    const url = URL.parse(value);
    return url?.protocol === 'https:' && !url.username && !url.password && outputOrigins.has(url.origin);
  };

  return createHttpProvider({
    providerId,
    modelTypes: [workflow.outputType],
    validateModel(modelId) {
      if (modelId !== workflow.id) throw new Error('Chenyu workflow is not configured for this provider');
    },
    mode: () => 'async',
    files: createFiles(client),
    fetch(input, init) {
      if (!allowsOutputUrl(String(input))) throw new Error('Chenyu returned media from an unconfigured origin');
      return client.fetch(input, { ...init, redirect: 'error' });
    },
    async start({ input, operationContext, signal, headers }) {
      if (!isObject(input.inputs)) throw new Error('Chenyu requires the workflow inputs object');
      const idempotencyKey = input.idempotencyKey ?? operationContext?.jobId ?? randomUUID();
      if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) throw new Error('Invalid Chenyu idempotency key');
      const data = await client.request('workflow/run/submit', 'submit', {
        method: 'POST', signal, headers,
        body: JSON.stringify({
          workflow_id: workflow.id,
          ...(workflow.revisionId ? { revision_id: workflow.revisionId } : {}),
          inputs: input.inputs,
          idempotency_key: idempotencyKey,
          accept_external_cost_risk: workflow.acceptExternalCostRisk === true,
        }),
      });
      const taskId = data.run_order_id;
      if (typeof taskId !== 'string' || !taskId.trim()) throw new Error('Chenyu submit did not return a run order ID');
      return { operation: { taskId }, metadata: runMetadata(taskId, data) };
    },
    async status({ operation, signal, headers }) {
      const taskId = isObject(operation) ? operation.taskId : undefined;
      if (typeof taskId !== 'string' || !taskId.trim()) throw new Error('Invalid Chenyu run order ID');
      const query = new URLSearchParams({ run_order_id: taskId });
      const execution = await client.request(`workflow/run/execution?${query}`, 'run execution', { signal, headers });
      const executionStatus = workflowStatus(execution.status);
      const order = !executionStatus || (executionStatus === 'succeeded' && workflow.waitForSettlement)
        ? await client.request(`workflow/run/info?${query}`, 'run info', { signal, headers })
        : undefined;
      const data = { ...execution, ...order, outputs: order?.outputs ?? execution.outputs };
      const status = executionStatus ?? workflowStatus(order?.run_status);
      const metadata = runMetadata(taskId, data);
      switch (status) {
        case 'queued': return { state: 'pending', phase: 'queued', metadata };
        case 'running': return { state: 'pending', phase: 'running', metadata };
        case 'failed': return { state: 'failed', error: 'Chenyu workflow failed', metadata };
        case 'canceled':
        case 'cancelled': return { state: 'failed', error: 'Chenyu workflow was canceled', metadata };
        case 'succeeded': {
          if (workflow.waitForSettlement && order?.settlement_status !== 'settled') {
            return { state: 'pending', phase: 'running', metadata };
          }
          const outputs = isObject(data.outputs) ? data.outputs : {};
          const selected = workflow.outputNames.map(name => Object.prototype.hasOwnProperty.call(outputs, name) ? outputs[name] : undefined);
          const media = selected.map(extractOutputValues);
          if (media.some(values => !values.length)) {
            return { state: 'failed', error: `Chenyu workflow is missing configured media outputs: ${workflow.outputNames.join(', ')}`, metadata };
          }
          if (media.flat().some(value => value.kind === 'url' && !allowsOutputUrl(value.value))) {
            return { state: 'failed', error: 'Chenyu returned media from an unconfigured origin', metadata };
          }
          const namesByMedia = new Map<string, string>();
          for (const [index, values] of media.entries()) {
            for (const value of values) {
              const key = `${value.kind}:${value.value}`;
              if (!namesByMedia.has(key)) namesByMedia.set(key, workflow.outputNames[index]!);
            }
          }
          return { state: 'completed', output: selected, metadata: { ...metadata, outputNames: [...namesByMedia.values()] } };
        }
        default: throw new Error(`Chenyu could not confirm workflow status for ${taskId} (execution: ${statusLabel(execution.status)}, order: ${statusLabel(order?.run_status)})`);
      }
    },
  }, options);
}

function statusLabel(value: unknown): string {
  if (value == null) return 'missing';
  if (typeof value !== 'string') return 'invalid';
  const normalized = value.trim().toLowerCase();
  return /^[a-z0-9_-]{1,48}$/.test(normalized) ? normalized : 'invalid';
}

function workflowStatus(value: unknown) {
  const status = statusLabel(value);
  switch (status) {
    case 'submitting':
    case 'pending_review':
    case 'queued':
      return 'queued';
    case 'running':
    case 'failed':
    case 'canceled':
    case 'cancelled':
    case 'succeeded':
      return status;
  }
}

function createClient(options: ChenyuConnectionOptions) {
  const config = normalizeProviderConfig(providerId, options, defaultBaseURL);
  return {
    baseURL: config.baseURL,
    fetch: config.fetch,
    async request(path: string, action: string, init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string | undefined> }) {
      const headers = new Headers(config.headers);
      for (const [name, value] of Object.entries(definedHeaders(init.headers))) headers.set(name, value);
      headers.set('authorization', `Bearer ${config.apiKey}`);
      headers.set('accept', 'application/json');
      if (typeof init.body === 'string') headers.set('content-type', 'application/json');
      else headers.delete('content-type');
      let response: Response;
      try {
        response = await config.fetch(`${config.baseURL}/${path}`, { ...init, headers, redirect: 'error' });
      } catch (error) {
        if (init.signal?.aborted) throw error;
        throw new Error(`Chenyu ${action} could not reach the API`);
      }
      if (!response.ok) throw new Error(`Chenyu ${action} failed (HTTP ${response.status})`);
      const body: unknown = await response.json().catch(() => null);
      if (!isObject(body) || typeof body.code !== 'number') throw new Error(`Chenyu ${action} returned an invalid response`);
      if (body.code !== 0) throw new Error(`Chenyu ${action} failed (code ${body.code})`);
      if (!isObject(body.data)) throw new Error(`Chenyu ${action} returned no data`);
      return body.data;
    },
  };
}

function createFiles(client: ReturnType<typeof createClient>): FilesV4 {
  return {
    specificationVersion: 'v4',
    provider: providerId,
    async uploadFile(options) {
      const blob = await uploadBlob(options);
      const form = new FormData();
      const kind = options.mediaType.split('/')[0];
      form.set('file', blob, options.filename ?? 'input');
      form.set('media_type', ['image', 'video', 'audio'].includes(kind) ? kind : 'file');
      form.set('purpose', 'temp_input');
      const data = await client.request('assets', 'upload', { method: 'POST', body: form, headers: options.headers, signal: options.abortSignal });
      const uri = data.asset_uri;
      if (typeof uri !== 'string' || !/^asset:\/\/asset_[\w-]+$/.test(uri)) throw new Error('Chenyu upload did not return an asset URI');
      return {
        providerReference: { chenyu: uri }, mediaType: options.mediaType, filename: options.filename,
        byteSize: blob.size, providerMetadata: { chenyu: { assetUri: uri } }, warnings: [],
      };
    },
  };
}

function runMetadata(taskId: string, data: Record<string, unknown>): Record<string, JSONValue> {
  const result: Record<string, JSONValue> = { runOrderId: taskId };
  for (const field of ['quote_amount', 'quote_currency', 'status', 'run_status', 'settlement_status', 'actual_execution_duration_sec', 'compute_cost', 'external_model_cost', 'total_cost', 'final_amount', 'error_code']) {
    const value = data[field];
    if (typeof value === 'string' || typeof value === 'number') result[field] = value;
  }
  return result;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
