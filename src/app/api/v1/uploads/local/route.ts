import { type NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { requireAuth } from '@/lib/api';
import { config } from '@/config/unifiedConfig';
import {
  MAX_UPLOAD_SIZE_BYTES,
  isAllowedUploadExtension,
} from '@/validators/uploadValidator';

export async function PUT(req: NextRequest) {
  const { error } = await requireAuth();
  if (error) return error;

  if (config.storage.enabled) {
    return NextResponse.json(
      { error: 'Local uploads are disabled when object storage is configured' },
      { status: 403 },
    );
  }

  const { searchParams } = new URL(req.url);
  const key = searchParams.get('key');

  if (!key || key.includes('..') || key.startsWith('/') || key.startsWith('\\')) {
    return NextResponse.json({ error: 'Invalid or missing file key' }, { status: 400 });
  }

  if (!isAllowedUploadExtension(key)) {
    return NextResponse.json(
      { error: 'Unsupported or blocked file extension' },
      { status: 400 },
    );
  }

  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_SIZE_BYTES) {
      return NextResponse.json(
        { error: `File exceeds maximum allowed size of ${MAX_UPLOAD_SIZE_BYTES} bytes` },
        { status: 413 },
      );
    }
  }

  try {
    const arrayBuffer = await req.arrayBuffer();
    if (arrayBuffer.byteLength === 0) {
      return NextResponse.json({ error: 'Empty upload body' }, { status: 400 });
    }
    if (arrayBuffer.byteLength > MAX_UPLOAD_SIZE_BYTES) {
      return NextResponse.json(
        { error: `File exceeds maximum allowed size of ${MAX_UPLOAD_SIZE_BYTES} bytes` },
        { status: 413 },
      );
    }

    const buffer = Buffer.from(arrayBuffer);
    const uploadsDir = path.resolve(process.cwd(), 'public', 'uploads');
    const targetFilePath = path.resolve(uploadsDir, key);

    if (!targetFilePath.startsWith(uploadsDir + path.sep)) {
      return NextResponse.json({ error: 'Invalid upload path' }, { status: 400 });
    }

    const dir = path.dirname(targetFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(targetFilePath, buffer);

    return NextResponse.json({ ok: true, key, size: buffer.length });
  } catch (err: unknown) {
    console.error('[Uploads Local] Error writing uploaded file:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to save local file' },
      { status: 500 },
    );
  }
}
