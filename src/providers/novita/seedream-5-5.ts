import type { PptaskDescription } from '../../core/types.ts';

export const NOVITA_SEEDREAM_55_MODEL = 'dola-seedream-5-5-261028';
const sizes = ['1K', '1.5K', '2K'];
const formats = ['jpeg', 'png'];
const defaults = { size: '1K', output_format: 'jpeg', watermark: false };

export function buildSeedream55Request(input: Record<string, unknown>): Record<string, unknown> {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) throw new Error('Novita Seedream 5.5 requires a prompt');
  if (input.n !== undefined && input.n !== 1) throw new Error('Novita Seedream 5.5 supports one output per request');
  if (input.mask != null) throw new Error('Novita Seedream 5.5 does not accept a mask');

  const size = String(input.size ?? defaults.size).trim().toUpperCase().replace('X', 'x');
  if (!sizes.includes(size)) {
    const dimensions = /^(\d{1,5})x(\d{1,5})$/.exec(size);
    const width = Number(dimensions?.[1]);
    const height = Number(dimensions?.[2]);
    if (!dimensions || width * height < 921600 || width * height > 4624220 || width / height < 1 / 16 || width / height > 16) {
      throw new Error('Novita Seedream 5.5 size must be 1K, 1.5K, 2K, or valid WIDTHxHEIGHT dimensions');
    }
  }
  const outputFormat = String(input.output_format ?? input.outputFormat ?? defaults.output_format).toLowerCase();
  if (!formats.includes(outputFormat)) throw new Error('Novita Seedream 5.5 output format must be jpeg or png');
  const watermark = input.watermark ?? defaults.watermark;
  if (typeof watermark !== 'boolean') throw new Error('Novita Seedream 5.5 watermark must be a boolean');

  const image = input.images ?? input.image ?? input.urls;
  const references = (Array.isArray(image) ? image : [image]).filter(value => value != null && value !== '');
  if (references.length > 10 || references.some(value => typeof value !== 'string' || !/^(?:https?:\/\/[^\s]+|data:image\/[\w.+-]+;base64,[A-Za-z0-9+/]+={0,2})$/i.test(value))) {
    throw new Error('Novita Seedream 5.5 accepts up to 10 HTTP(S) URLs or Base64 reference images');
  }

  return {
    model: NOVITA_SEEDREAM_55_MODEL,
    prompt,
    size,
    ...(references.length ? { image: references.length === 1 ? references[0] : references } : {}),
    response_format: 'url',
    output_format: outputFormat,
    watermark,
  };
}

export function describeSeedream55(): PptaskDescription {
  return {
    providerId: 'novita', modelId: NOVITA_SEEDREAM_55_MODEL, modelType: 'image', title: 'Seedream 5.5',
    inputSchema: {
      type: 'object', required: ['prompt'], properties: {
        prompt: { type: 'string' },
        image: { type: 'array', items: { type: 'string' }, maxItems: 10 },
        size: { type: 'string', description: '1K, 1.5K, 2K, or WIDTHxHEIGHT' },
        output_format: { type: 'string', enum: formats },
        watermark: { type: 'boolean' },
      },
    },
    defaultInput: { prompt: '', image: [], ...defaults },
    capabilities: { cancel: false },
  };
}
