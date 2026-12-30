import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs/promises';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB

// Allowlist of accepted MIME types mapped to the canonical, server-controlled
// file extension. The client-supplied filename is NEVER used in a filesystem
// path; only these extensions are ever written to disk.
const ALLOWED_TYPES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/x-msvideo': '.avi',
  'video/x-matroska': '.mkv',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};

export async function POST(request: NextRequest) {
  try {
    // Require an authenticated session — uploads must never be anonymous.
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const formData = await request.formData();
    const files = formData.getAll('files') as File[];

    if (!files || files.length === 0) {
      return NextResponse.json(
        { error: 'No files provided' },
        { status: 400 }
      );
    }

    const uploadResults = [];

    for (const file of files) {
      try {
        // Validate type against the allowlist and reject oversized files
        // BEFORE writing anything to disk.
        const safeExt = ALLOWED_TYPES[file.type];
        if (!safeExt) {
          uploadResults.push({
            originalName: file.name,
            error: `Unsupported file type: ${file.type || 'unknown'}`,
            success: false,
          });
          continue;
        }
        if (file.size > MAX_FILE_SIZE) {
          uploadResults.push({
            originalName: file.name,
            error: 'File exceeds the 100MB size limit',
            success: false,
          });
          continue;
        }

        // Server-generated name: no client input in the path.
        const permanentDir = path.join(process.cwd(), 'uploads', 'content');
        await fs.mkdir(permanentDir, { recursive: true });
        const finalFileName = `${randomUUID()}${safeExt}`;
        const buffer = Buffer.from(await file.arrayBuffer());

        // An image must decode as one; its small copy is made from it.
        let thumbnailUrl: string | null = null;
        if (file.type.startsWith('image/')) {
          const thumbnailFileName = `thumb-${finalFileName}`;
          await sharp(buffer)
            .rotate()
            .resize(600, 600, { fit: 'inside', withoutEnlargement: true })
            .toFile(path.join(permanentDir, thumbnailFileName));
          thumbnailUrl = `/api/files/content/${thumbnailFileName}`;
        }
        await fs.writeFile(path.join(permanentDir, finalFileName), buffer);

        uploadResults.push({
          id: Math.random().toString(36).substring(2),
          originalName: file.name,
          fileName: finalFileName,
          mimeType: file.type,
          size: file.size,
          url: `/api/files/content/${finalFileName}`,
          thumbnailUrl,
          success: true
        });

      } catch (fileError) {
        console.error(`Error processing file ${file.name}:`, fileError);
        uploadResults.push({
          originalName: file.name,
          error: fileError instanceof Error ? fileError.message : 'Unknown error',
          success: false
        });
      }
    }

    return NextResponse.json({
      success: true,
      files: uploadResults
    });

  } catch (error) {
    console.error('Upload error:', error);
    return NextResponse.json(
      { 
        error: 'Upload failed',
        details: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    );
  }
}

// Handle file size limit errors
export async function GET() {
  return NextResponse.json({ 
    message: 'File upload endpoint. Use POST to upload files.',
    limits: {
      maxFileSize: '100MB',
      allowedTypes: [
        'Images: JPEG, PNG, GIF, WebP',
        'Videos: MP4, MOV, AVI, MKV', 
        'Audio: MP3, WAV, AAC, OGG',
        'Documents: PDF, DOC, DOCX'
      ]
    }
  });
}