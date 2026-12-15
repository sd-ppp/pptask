import { uploadFile } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { createChenyuProvider, getChenyuWorkflowInfo } from '../../src/index.ts';

const workflow = { id: 'wf_photo', revisionId: 'wfr_release', outputType: 'image', outputNames: ['n9_images'], outputOrigins: ['https://cdn.example.test'] } as const;
const api = 'https://www.chenyu.cn/api/open/v2';
const imageUrl = 'https://cdn.example.test/a.png';
const ok = (data: object) => Response.json({ code: 0, data });

function start(provider: ReturnType<typeof createChenyuProvider>) {
  return provider.jobs.start<{ images: Uint8Array[] }>({
    model: provider.imageModel(workflow.id),
    input: { prompt: 'ignored generic prompt', n: 1, providerOptions: { chenyu: { inputs: { n5_photo: 'asset://asset_photo' }, idempotencyKey: 'sixi-job-1' } } },
  });
}

describe('Chenyu workflows', () => {
  it('reads a workflow manifest and uploads local media as a temporary asset', async () => {
    const manifest = { revision_id: workflow.revisionId, editable_parameter_manifest: [], candidate_output_manifest: [] };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ok(manifest))
      .mockResolvedValueOnce(ok({ asset_uri: 'asset://asset_photo' }));
    const options = { apiKey: 'test-key', fetch: fetchMock };
    expect(await getChenyuWorkflowInfo(workflow.id, options)).toEqual(manifest);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${api}/workflow/market/info?workflow_id=wf_photo`);
    const provider = createChenyuProvider({ ...options, workflow });
    const result = await uploadFile({ api: provider, data: new Uint8Array([1]), filename: 'a.png', mediaType: 'image/png' });
    expect(result.providerReference).toEqual({ chenyu: 'asset://asset_photo' });
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe(`${api}/assets`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-key');
    expect(new Headers(init?.headers).has('content-type')).toBe(false);
    const multipart = init?.body as FormData;
    expect(multipart.get('purpose')).toBe('temp_input');
    expect(multipart.get('media_type')).toBe('image');
    await expect((multipart.get('file') as File).arrayBuffer()).resolves.toEqual(new Uint8Array([1]).buffer);
  });

  it('polls through submitting, queued and running before reading the configured output without resubmitting', async () => {
    const statuses = ['submitting', 'submitting', 'queued', 'running', 'succeeded'];
    const fetchMock = vi.fn<typeof fetch>(async target => {
      const url = String(target);
      if (url === `${api}/workflow/run/submit`) return ok({ run_order_id: 'wfrun_photo' });
      if (url === `${api}/workflow/run/info?run_order_id=wfrun_photo`) return ok({ run_status: 'submitting' });
      if (url === `${api}/workflow/run/execution?run_order_id=wfrun_photo`) {
        const status = statuses.shift();
        return status === 'succeeded'
          ? ok({ status, final_amount: '0.0040', quote_currency: 'CNY', outputs: { n9_images: [imageUrl], unrelated: 'https://wrong.test/preview.png' } })
          : ok({ status });
      }
      if (url === imageUrl) return new Response(new Uint8Array([4]));
      throw new Error('Unexpected URL in Chenyu polling test');
    });
    const provider = createChenyuProvider({ apiKey: 'key', workflow, fetch: fetchMock, pollIntervalMs: 1 });
    expect(() => provider.imageModel('wf_other')).toThrow('not configured');
    const job = await start(provider);
    const resumed = await provider.jobs.resume<{ images: Uint8Array[]; providerMetadata: unknown }>(job.id);
    const result = await resumed.wait();
    expect(result.images).toEqual([new Uint8Array([4])]);
    expect(result.providerMetadata).toMatchObject({ chenyu: { runOrderId: 'wfrun_photo', final_amount: '0.0040' } });
    const calls = fetchMock.mock.calls;
    expect(calls.map(([url]) => url)).toEqual([
      `${api}/workflow/run/submit`,
      `${api}/workflow/run/execution?run_order_id=wfrun_photo`,
      `${api}/workflow/run/execution?run_order_id=wfrun_photo`,
      `${api}/workflow/run/execution?run_order_id=wfrun_photo`,
      `${api}/workflow/run/execution?run_order_id=wfrun_photo`,
      `${api}/workflow/run/execution?run_order_id=wfrun_photo`,
      imageUrl,
    ]);
    expect(JSON.parse(String(calls[0]?.[1]?.body))).toEqual({
      workflow_id: workflow.id, revision_id: workflow.revisionId, inputs: { n5_photo: 'asset://asset_photo' },
      idempotency_key: 'sixi-job-1', accept_external_cost_risk: false,
    });
    expect(new Headers(calls[calls.length - 1]?.[1]?.headers).has('authorization')).toBe(false);
  });

  it.each(['running', 'submitting', 'pending_review'])('keeps polling the same order when execution status is unrecognized but the order is %s', async orderStatus => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ run_order_id: 'wfrun_photo' }))
      .mockResolvedValueOnce(ok({ status: 'engine_pending' }))
      .mockResolvedValueOnce(ok({ run_status: orderStatus }))
      .mockResolvedValueOnce(ok({ status: 'succeeded', outputs: { n9_images: [imageUrl] } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([4])));
    const provider = createChenyuProvider({ apiKey: 'test-key', workflow, fetch: fetchMock, pollIntervalMs: 1 });
    await expect((await start(provider)).wait()).resolves.toMatchObject({ images: [new Uint8Array([4])] });
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual([
      [`${api}/workflow/run/submit`, 'POST'],
      [`${api}/workflow/run/execution?run_order_id=wfrun_photo`, 'GET'],
      [`${api}/workflow/run/info?run_order_id=wfrun_photo`, 'GET'],
      [`${api}/workflow/run/execution?run_order_id=wfrun_photo`, 'GET'],
      [imageUrl, 'GET'],
    ]);
  });

  it.each(['succeeded', 'failed'])('waits through repeated pending_review before the order becomes %s', async terminal => {
    const executionUrl = `${api}/workflow/run/execution?run_order_id=wfrun_photo`;
    const orderUrl = `${api}/workflow/run/info?run_order_id=wfrun_photo`;
    const statuses = Array<string>(8).fill('pending_review').concat(['queued', 'running', terminal]);
    const fetchMock = vi.fn<typeof fetch>(async target => {
      const url = String(target);
      if (url === `${api}/workflow/run/submit`) return ok({ run_order_id: 'wfrun_photo' });
      if (url === orderUrl) return ok({ run_status: 'pending_review' });
      if (url === imageUrl) return new Response(new Uint8Array([4]));
      if (url === executionUrl) {
        const status = statuses.shift();
        if (status === 'succeeded') return ok({ status, outputs: { n9_images: [imageUrl] } });
        if (status) return ok({ status });
      }
      throw new Error('Unexpected Chenyu polling request');
    });
    const provider = createChenyuProvider({ apiKey: 'test-key', workflow, fetch: fetchMock, pollIntervalMs: 1 });
    const result = (await start(provider)).wait();
    if (terminal === 'succeeded') await expect(result).resolves.toMatchObject({ images: [new Uint8Array([4])] });
    else await expect(result).rejects.toThrow(/^Chenyu workflow failed$/);
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual([
      [`${api}/workflow/run/submit`, 'POST'],
      ...Array.from({ length: 11 }, () => [executionUrl, 'GET']),
      ...(terminal === 'succeeded' ? [[imageUrl, 'GET']] : []),
    ]);
  });

  it('recovers configured outputs from a completed order even if execution status is absent', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ run_order_id: 'wfrun_photo' }))
      .mockResolvedValueOnce(ok({ queue_info: null }))
      .mockResolvedValueOnce(ok({ run_status: 'succeeded', outputs: { n9_images: [imageUrl] } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([4])));
    const provider = createChenyuProvider({ apiKey: 'test-key', workflow, fetch: fetchMock });
    await expect((await start(provider)).wait()).resolves.toMatchObject({ images: [new Uint8Array([4])] });
    expect(fetchMock.mock.calls[2]?.[0]).toBe(`${api}/workflow/run/info?run_order_id=wfrun_photo`);
  });

  it('fails explicitly when a completed run lacks the assigned output', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ run_order_id: 'wfrun_photo' }))
      .mockResolvedValueOnce(ok({ status: 'succeeded', outputs: { unrelated: imageUrl } }));
    const provider = createChenyuProvider({ apiKey: 'key', workflow, fetch: fetchMock });
    await expect((await start(provider)).wait()).rejects.toThrow('n9_images');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns a configured video URL without downloading it', async () => {
    const url = 'https://www.chenyu.cn/media/clip.mp4';
    const videoWorkflow = { id: 'wf_video', revisionId: 'wfr_video', outputType: 'video', outputNames: ['n7_video'] } as const;
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ run_order_id: 'wfrun_video' }))
      .mockResolvedValueOnce(ok({ status: 'succeeded', outputs: { n7_video: url } }));
    const provider = createChenyuProvider({ apiKey: 'key', workflow: videoWorkflow, fetch: fetchMock });
    const job = await provider.jobs.start<{ videos: unknown[] }>({
      model: provider.videoModel(videoWorkflow.id), input: { prompt: 'test', n: 1, providerOptions: { chenyu: { inputs: {} } } },
    });
    await expect(job.wait()).resolves.toMatchObject({ videos: [{ type: 'url', url }] });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).idempotency_key).toBe(job.id);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not download an output from an unconfigured origin', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ run_order_id: 'wfrun_photo' }))
      .mockResolvedValueOnce(ok({ status: 'succeeded', outputs: { n9_images: 'https://unconfigured.test/output.png' } }));
    const provider = createChenyuProvider({ apiKey: 'key', workflow, fetch: fetchMock });
    await expect((await start(provider)).wait()).rejects.toThrow('unconfigured origin');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports submission failure without a second POST or echoing the upstream error body', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 17, msg: 'private request data' }));
    const provider = createChenyuProvider({ apiKey: 'key', workflow, fetch: fetchMock });
    await expect(start(provider)).rejects.toThrow(/^Chenyu submit failed \(code 17\)$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
