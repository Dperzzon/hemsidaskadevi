'use strict';

const crypto = require('node:crypto');

// Resend tillåter max 40 MB per mejl inklusive bilagor efter Base64-kodning.
// Vi håller marginal för HTML/text och sätter därför en lägre gräns för PDF:en.
const RESEND_MAX_EMAIL_BYTES = 40 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const DEFAULT_CONTAINER = 'quote-attachments';
const BLOB_API_VERSION = '2021-12-02';

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function validateAttachmentSize(pdfBuffer, mail = null) {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
    throw Object.assign(new Error('PDF-bilagan saknas eller är tom.'), {
      code: 'ATTACHMENT_MISSING',
      status: 422
    });
  }
  if (pdfBuffer.length > MAX_ATTACHMENT_BYTES) {
    throw Object.assign(new Error('PDF-bilagan är för stor för att bifogas. Resends storleksgräns är 40 MB per mejl inklusive Base64-kodning.'), {
      code: 'ATTACHMENT_TOO_LARGE',
      status: 413
    });
  }
  if (mail) {
    const base64Length = Math.ceil(pdfBuffer.length / 3) * 4;
    const htmlBytes = Buffer.byteLength(String(mail.html ?? ''), 'utf8');
    const textBytes = Buffer.byteLength(String(mail.body ?? ''), 'utf8');
    if (base64Length + htmlBytes + textBytes > RESEND_MAX_EMAIL_BYTES) {
      throw Object.assign(new Error('Mejlet med bifogad PDF överstiger Resends storleksgräns på 40 MB.'), {
        code: 'EMAIL_TOO_LARGE',
        status: 413
      });
    }
  }
  return true;
}

function createDemoAttachmentStore() {
  const blobs = new Map();
  return {
    type: 'demo',
    containerName: 'demo-quote-attachments',
    blobs,
    async put(blobName, pdfBuffer, metadata = {}) {
      const buffer = Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer);
      validateAttachmentSize(buffer);
      const base64 = buffer.toString('base64');
      const record = {
        blobName,
        containerName: 'demo-quote-attachments',
        filename: String(metadata.filename ?? ''),
        contentType: String(metadata.contentType ?? 'application/pdf'),
        size: buffer.length,
        base64Size: base64.length,
        sha256: sha256(buffer),
        base64
      };
      blobs.set(blobName, record);
      return record;
    },
    async get(blobName) {
      return blobs.get(blobName) ?? null;
    },
    async remove(blobName) {
      blobs.delete(blobName);
    }
  };
}

function createBlobAttachmentStore(options = {}) {
  const accountName = options.accountName ?? process.env.AZURE_STORAGE_ACCOUNT_NAME;
  const containerName = options.containerName ?? process.env.QUOTE_ATTACHMENTS_CONTAINER ?? DEFAULT_CONTAINER;
  const fetchImpl = options.fetchImpl ?? fetch;
  const tokenProvider = options.tokenProvider;
  if (!accountName) throw new Error('Lagringskonto för offertbilagor saknas.');
  if (!tokenProvider) throw new Error('Tokenleverantör för offertbilagor saknas.');

  function blobUrl(blobName) {
    const encoded = String(blobName).split('/').map(encodeURIComponent).join('/');
    return `https://${accountName}.blob.core.windows.net/${encodeURIComponent(containerName)}/${encoded}`;
  }

  async function blobRequest(method, blobName, init = {}) {
    const token = await tokenProvider.getToken();
    return fetchImpl(blobUrl(blobName), {
      ...init,
      method,
      headers: {
        'x-ms-version': BLOB_API_VERSION,
        Authorization: `Bearer ${token.accessToken}`,
        ...(init.headers ?? {})
      }
    });
  }

  return {
    type: 'blob',
    containerName,
    blobUrl,
    async put(blobName, pdfBuffer, metadata = {}) {
      const buffer = Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer);
      validateAttachmentSize(buffer);
      const base64 = buffer.toString('base64');
      const response = await blobRequest('PUT', blobName, {
        body: base64,
        headers: {
          'x-ms-blob-type': 'BlockBlob',
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': String(Buffer.byteLength(base64, 'utf8'))
        }
      });
      if (![200, 201].includes(response.status)) {
        throw Object.assign(new Error(`PDF-bilagan kunde inte laddas upp (${response.status}).`), {
          code: 'ATTACHMENT_UPLOAD_FAILED',
          status: 502
        });
      }
      return {
        blobName,
        containerName,
        filename: String(metadata.filename ?? ''),
        contentType: String(metadata.contentType ?? 'application/pdf'),
        size: buffer.length,
        base64Size: Buffer.byteLength(base64, 'utf8'),
        sha256: sha256(buffer)
      };
    },
    async get(blobName) {
      const response = await blobRequest('GET', blobName, {
        headers: { Accept: 'text/plain' }
      });
      if (response.status === 404) return null;
      if (response.status !== 200) {
        throw Object.assign(new Error(`PDF-bilagan kunde inte läsas (${response.status}).`), {
          code: 'ATTACHMENT_READ_FAILED',
          status: 502
        });
      }
      const base64 = await response.text();
      return { blobName, containerName, base64 };
    },
    async remove(blobName) {
      try {
        await blobRequest('DELETE', blobName);
      } catch {
        // Livscykelhanteringen städar eventuella rester.
      }
    }
  };
}

module.exports = {
  RESEND_MAX_EMAIL_BYTES,
  MAX_ATTACHMENT_BYTES,
  DEFAULT_CONTAINER,
  sha256,
  validateAttachmentSize,
  createDemoAttachmentStore,
  createBlobAttachmentStore
};
