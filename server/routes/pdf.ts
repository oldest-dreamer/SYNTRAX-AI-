import { Router } from 'express';
import {
  extractQuestionsFromScannedImages,
  type ChatImageAttachment,
  type ChatImageMimeType,
} from '../chatEngine.ts';
import { formatSafeUserErrorMessage } from '../lib/errorSanitizer.ts';
import { requireFirebaseAuth, type AuthenticatedRequest } from '../middleware/auth.ts';
import { toolsBurstRateLimit } from '../middleware/rateLimit.ts';
import { isVerifiedAdmin } from '../tierService.ts';

export const pdfRouter = Router();

const MAX_EXTRACTOR_PAGES = 3;
const MAX_EXTRACTOR_IMAGE_BASE64_CHARS = 3_000_000; // ~2.25 MB raw JPEG per scanned page
const VALID_IMAGE_MIME_TYPES = new Set<ChatImageMimeType>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const DATA_URL_PREFIX_REGEX = /^data:(image\/(?:jpeg|jpg|png|webp));base64,/i;
const BASE64_PAYLOAD_REGEX = /^[A-Za-z0-9+/]+=*$/;
const PROVIDER_LEAK_REGEX =
  /\b(?:gemini|groq|mistral|openrouter|sambanova|cohere|cloudflare|z\.ai|zai|qwen|llama|deepseek|nemotron|ernie|flash-lite|gemma|command-a|gpt-oss)\b/i;

type SanitizedExtractPage = ChatImageAttachment & { pageNumber?: number };

function normalizeMimeType(raw: string): ChatImageMimeType | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'image/jpg') {
    return 'image/jpeg';
  }
  return VALID_IMAGE_MIME_TYPES.has(lower as ChatImageMimeType)
    ? (lower as ChatImageMimeType)
    : null;
}

function validateAndSanitizeExtractImages(
  body: Record<string, unknown>
): { ok: true; images: SanitizedExtractPage[] } | { ok: false; message: string } {
  const rawList = Array.isArray(body.images)
    ? body.images
    : Array.isArray(body.pages)
      ? body.pages
      : null;

  if (!rawList || rawList.length === 0) {
    return {
      ok: false,
      message: 'Provide 1 to 3 scanned page images in "images" (base64 JPEG).',
    };
  }

  if (rawList.length > MAX_EXTRACTOR_PAGES) {
    return {
      ok: false,
      message: `At most ${MAX_EXTRACTOR_PAGES} scanned pages may be extracted per request.`,
    };
  }

  const sanitized: SanitizedExtractPage[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    let rawBase64 = '';
    let detectedMime: ChatImageMimeType | null = null;
    let pageNumber: number | undefined;
    let name: string | undefined;

    if (typeof item === 'string') {
      const trimmed = item.trim();
      const prefixMatch = trimmed.match(DATA_URL_PREFIX_REGEX);
      if (prefixMatch) {
        detectedMime = normalizeMimeType(prefixMatch[1]);
        rawBase64 = trimmed.slice(prefixMatch[0].length).replace(/\s+/g, '');
      } else {
        detectedMime = 'image/jpeg';
        rawBase64 = trimmed.replace(/\s+/g, '');
      }
    } else if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      const rawDataField =
        typeof rec.base64Data === 'string'
          ? rec.base64Data
          : typeof rec.data === 'string'
            ? rec.data
            : typeof rec.image === 'string'
              ? rec.image
              : '';
      const trimmed = rawDataField.trim();
      const prefixMatch = trimmed.match(DATA_URL_PREFIX_REGEX);
      if (prefixMatch) {
        detectedMime = normalizeMimeType(prefixMatch[1]);
        rawBase64 = trimmed.slice(prefixMatch[0].length).replace(/\s+/g, '');
      } else {
        rawBase64 = trimmed.replace(/\s+/g, '');
      }

      if (typeof rec.mimeType === 'string' && rec.mimeType.trim().length > 0) {
        detectedMime = normalizeMimeType(rec.mimeType);
      } else if (!detectedMime) {
        detectedMime = 'image/jpeg';
      }

      if (
        typeof rec.pageNumber === 'number' &&
        Number.isInteger(rec.pageNumber) &&
        rec.pageNumber >= 1 &&
        rec.pageNumber <= 10_000
      ) {
        pageNumber = rec.pageNumber;
      }

      if (typeof rec.name === 'string' && rec.name.trim().length > 0) {
        name = rec.name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160);
      }
    } else {
      return { ok: false, message: `Scanned page image #${i + 1} is invalid.` };
    }

    if (!detectedMime) {
      return {
        ok: false,
        message: `Scanned page image #${i + 1} must be a JPEG, PNG, or WebP image.`,
      };
    }

    if (rawBase64.length === 0) {
      return {
        ok: false,
        message: `Scanned page image #${i + 1} is missing base64 image data.`,
      };
    }

    if (rawBase64.length > MAX_EXTRACTOR_IMAGE_BASE64_CHARS) {
      return {
        ok: false,
        message: `Scanned page image #${i + 1} exceeds the per-page size limit. Please compress the scan and retry.`,
      };
    }

    if (!BASE64_PAYLOAD_REGEX.test(rawBase64)) {
      return {
        ok: false,
        message: `Scanned page image #${i + 1} has malformed base64 data.`,
      };
    }

    sanitized.push({
      ...(name ? { name } : {}),
      ...(pageNumber !== undefined ? { pageNumber } : {}),
      mimeType: detectedMime,
      base64Data: rawBase64,
    });
  }

  return { ok: true, images: sanitized };
}

/**
 * POST /api/pdf/extract-questions
 * Authenticated lightweight vision question extractor for 1–3 scanned Question Paper JPEG pages.
 * Routes strictly to vision-capable models (prioritizing Gemini vision) and enforces Stealth Mode
 * by stripping provider/model/trace diagnostics whenever `!isAdmin`.
 */
pdfRouter.post(
  '/extract-questions',
  requireFirebaseAuth,
  toolsBurstRateLimit,
  async (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser;
    if (!authUser) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Verified Firebase user is required.',
      });
      return;
    }

    // Determine admin status strictly from the verified Firebase ID token — never trust req.body
    const isAdmin = isVerifiedAdmin(authUser);
    const body = (req.body ?? {}) as Record<string, unknown>;

    const imageCheck = validateAndSanitizeExtractImages(body);
    if (!imageCheck.ok) {
      res.status(400).json({
        error: 'InvalidImages',
        message: imageCheck.message,
      });
      return;
    }

    const fileName =
      typeof body.fileName === 'string' && body.fileName.trim().length > 0
        ? body.fileName.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160)
        : undefined;
    const pageRange =
      typeof body.pageRange === 'string' && body.pageRange.trim().length > 0
        ? body.pageRange.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60)
        : undefined;

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const result = await extractQuestionsFromScannedImages({
        images: imageCheck.images,
        fileName,
        pageRange,
        signal: abortController.signal,
      });

      // Strict Stealth Mode: non-admin users NEVER receive provider, model, or trace metadata
      if (!isAdmin) {
        res.status(200).json({
          questions: result.questions,
          truncatedWarning: result.truncatedWarning,
        });
        return;
      }

      res.status(200).json({
        questions: result.questions,
        truncatedWarning: result.truncatedWarning,
        meta: {
          provider: result.provider,
          model: result.model,
          attemptTrace: result.attemptTrace,
          latencyMs: result.latencyMs,
        },
      });
    } catch (error) {
      if (abortController.signal.aborted || res.writableEnded) {
        return;
      }
      const safeMessage = formatSafeUserErrorMessage(error, {
        isAdmin,
        fallbackMessage:
          'Unable to extract questions from the scanned pages right now. Please try again shortly.',
      });

      res.status(502).json({
        error: 'VisionExtractionFailed',
        message: safeMessage,
      });
    }
  }
);
