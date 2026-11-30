import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'crypto';
import { config } from '@/config/unifiedConfig';
import { extractFileExtension } from '@/validators/uploadValidator';

let s3Client: S3Client | null = null;

function getS3Client(): S3Client {
  if (!s3Client) {
    s3Client = new S3Client({
      region: config.storage.region || 'us-east-1',
      ...(config.storage.endpoint ? { endpoint: config.storage.endpoint } : {}),
      forcePathStyle: config.storage.forcePathStyle,
      credentials: {
        accessKeyId: config.storage.accessKeyId || '',
        secretAccessKey: config.storage.secretAccessKey || '',
      },
    });
  }
  return s3Client;
}

export const uploadService = {
  async generatePresignedUrl(
    fileName: string,
    contentType: string,
    folder: string,
    fileSize?: number,
  ) {
    const ext = extractFileExtension(fileName) || 'bin';
    const key = `${folder}/${randomUUID()}.${ext}`;

    if (!config.storage.enabled) {
      const localUrl = `/api/v1/uploads/local?key=${encodeURIComponent(key)}`;
      return {
        uploadUrl: localUrl,
        url: localUrl,
        key,
        publicUrl: `/uploads/${key}`,
      };
    }

    const client = getS3Client();
    const signedUrl = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: config.storage.bucket,
        Key: key,
        ContentType: contentType,
        ...(fileSize !== undefined ? { ContentLength: fileSize } : {}),
      }),
      { expiresIn: 300 },
    );

    const publicUrl = config.storage.publicUrl
      ? `${config.storage.publicUrl.replace(/\/$/, '')}/${key}`
      : await this.getSignedDownloadUrl(key);

    return {
      uploadUrl: signedUrl,
      url: signedUrl,
      key,
      publicUrl,
    };
  },

  async getSignedDownloadUrl(key: string, expiresInSeconds = 300): Promise<string> {
    if (!config.storage.enabled) {
      return `/uploads/${key}`;
    }

    const client = getS3Client();
    return getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: config.storage.bucket,
        Key: key,
      }),
      { expiresIn: expiresInSeconds },
    );
  },
};
