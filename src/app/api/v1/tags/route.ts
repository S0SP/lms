import { type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError, parseBody } from '@/lib/api';
import { db } from '@/lib/drizzle';
import { tags, orgs } from '@/db/schema';
import { eq, and, desc } from 'drizzle-orm';

const createTagSchema = z.object({
  name: z.string().trim().min(1, 'Tag name is required').max(64),
  colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  category: z.enum(['core', 'language', 'curriculum', 'custom']).optional(),
});

async function resolveSessionOrgId(session: any): Promise<string | null> {
  const sessionOrgId = session?.user?.orgId as string | undefined;
  if (sessionOrgId) return sessionOrgId;
  const [firstOrg] = await db.select({ id: orgs.id }).from(orgs).limit(1);
  return firstOrg?.id ?? null;
}

// GET /api/v1/tags
export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const orgId = await resolveSessionOrgId(session);
  if (!orgId) return apiSuccess([]);

  const tagList = await db
    .select()
    .from(tags)
    .where(eq(tags.orgId, orgId))
    .orderBy(desc(tags.createdAt))
    .limit(200);

  return apiSuccess(tagList);
}

// POST /api/v1/tags
export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator']);
  if (error) return error;

  const { data: parsedBody, error: bodyError } = await parseBody(req, createTagSchema);
  if (bodyError || !parsedBody) return bodyError!;

  const orgId = await resolveSessionOrgId(session);
  if (!orgId) return apiError('Organisation not found', 404);

  const name = parsedBody.name;

  // Check if tag already exists
  const [existing] = await db
    .select()
    .from(tags)
    .where(and(eq(tags.orgId, orgId), eq(tags.name, name)))
    .limit(1);

  if (existing) {
    return apiSuccess(existing);
  }

  const [newTag] = await db
    .insert(tags)
    .values({
      orgId,
      name,
      colorHex: parsedBody.colorHex || parsedBody.color || '#3b82f6',
      category: parsedBody.category || 'custom',
    })
    .returning();

  return apiSuccess(newTag, undefined, 201);
}
