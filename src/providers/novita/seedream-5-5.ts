import type { PptaskDescription } from '../../core/types.ts';

export const NOVITA_SEEDREAM_55_MODEL = 'dola-seedream-5-5-261028';
const sizes = ['1K', '1.5K', '2K'];
const formats = ['jpeg', 'png'];
const defaults = { size: '1K', output_format: 'jpeg', watermark: false };

const dimensionsByTier: Record<string, Record<string, string>> = {
  '1K': { '1:1': '1024x1024', '4:3': '1152x864', '16:9': '1424x800', '3:2': '1248x832', '21:9': '1568x672' },
  '1.5K': { '1:1': '1536x1536', '4:3': '1792x1344', '16:9': '2048x1152', '3:2': '1872x1248', '21:9': '2352x1008' },
  '2K': { '1:1': '2048x2048', '4:3': '2368x1776', '16:9': '2816x1584', '3:2': '2496x1664', '21:9': '3136x1344' },
};
const ratios = ['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'];
const backgrounds = ['auto', 'opaque', 'transparent'];

function sizedRatio(size: string, ratio: string) {
  if (ratio === 'auto') return size;
  if (!ratios.includes(ratio) || !sizes.includes(size)) throw new Error('请选择有效画面比例，自定义尺寸需使用 auto');
  const table = dimensionsByTier[size];
  return table[ratio] ?? table[ratio.split(':').reverse().join(':')].split('x').reverse().join('x');
}

export function buildSeedream55Request(input: Record<string, unknown>): Record<string, unknown> {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  const layers = input.layerDecomposition ?? input.layer_decomposition ?? false;
  const ocr = input.textRecognition ?? input.text_recognition ?? false;
  const ratio = String(input.aspectRatio ?? input.aspect_ratio ?? 'auto');
  const background = String(input.background ?? 'auto');
  if (typeof layers !== 'boolean' || typeof ocr !== 'boolean') throw new Error('分层和 OCR 必须是布尔值');
  if (!backgrounds.includes(background)) throw new Error('无效背景模式');
  if (ocr && !layers) throw new Error('文字识别需要开启图层分离');
  if (input.seed != null || input.sequential_image_generation === 'auto') throw new Error('Seedream 5.5 暂不支持随机种子或连续生图');
  if (!prompt && !layers) throw new Error('Novita Seedream 5.5 requires a prompt');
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

  if (layers && references.length !== 1) throw new Error('图层分离需要一张原图');
  if (layers && (ratio !== 'auto' || background !== 'auto' || !sizes.includes(size))) {
    throw new Error('图层分离保留原图比例，请选择分辨率档位并将画面比例和背景设为 auto');
  }
  return {
    ...(layers ? { layer_decomposition: true, layer_decomposition_options: { text_recognition: ocr } }
      : background === 'auto' ? {} : { background }),
    model: NOVITA_SEEDREAM_55_MODEL,
    ...(prompt ? { prompt } : {}),
    size: sizedRatio(size, ratio),
    ...(references.length ? { image: references.length === 1 ? references[0] : references } : {}),
    response_format: 'url',
    output_format: background === 'transparent' ? 'png' : outputFormat,
    watermark,
  };
}

export function describeSeedream55(): PptaskDescription {
  return {
    providerId: 'novita', modelId: NOVITA_SEEDREAM_55_MODEL, modelType: 'image', title: 'Seedream 5.5',
    inputSchema: {
      type: 'object', properties: {
        aspectRatio: { type: 'string', enum: ratios }, background: { type: 'string', enum: backgrounds },
        layerDecomposition: { type: 'boolean' }, textRecognition: { type: 'boolean' },
        prompt: { type: 'string' },
        image: { type: 'array', items: { type: 'string' }, maxItems: 10 },
        size: { type: 'string', description: '1K, 1.5K, 2K, or WIDTHxHEIGHT' },
        output_format: { type: 'string', enum: formats },
        watermark: { type: 'boolean' },
      },
    },
    defaultInput: { prompt: '', image: [], aspectRatio: 'auto', background: 'auto', layerDecomposition: false, textRecognition: false, ...defaults },
    capabilities: { cancel: false },
  };
}
