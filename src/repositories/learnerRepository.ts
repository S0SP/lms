import crypto from 'node:crypto';
import { db } from '@/lib/drizzle';
import { users, learnerProfiles, parentProfiles, tags, learnerTags, courseEnrollments, courseEducators } from '@/db/schema';
import { eq, ilike, or, and, desc, sql, inArray } from 'drizzle-orm';
import { hash } from '@node-rs/argon2';
import { z } from 'zod';
import { createLearnerSchema } from '@/validators/learnerValidator';

export interface LearnerQueryFilters {
  q?: string;
  page?: number;
  perPage?: number;
  educatorId?: string;
}

export const learnerRepository = {
  async findMany(filters: LearnerQueryFilters) {
    const q = filters.q ?? '';
    const page = filters.page || 1;
    const perPage = filters.perPage || 20;

    const conditions = [eq(users.role, 'learner')];

    if (filters.educatorId) {
      conditions.push(
        inArray(
          users.id,
          db
            .select({ learnerId: courseEnrollments.learnerId })
            .from(courseEnrollments)
            .innerJoin(courseEducators, eq(courseEnrollments.courseId, courseEducators.courseId))
            .where(eq(courseEducators.educatorId, filters.educatorId)),
        ),
      );
    }

    if (q) {
      conditions.push(
        or(ilike(users.name, `%${q}%`), ilike(users.email, `%${q}%`), ilike(users.phone ?? sql`''`, `%${q}%`))!,
      );
    }

    const searchWhere = and(...conditions);

    const [learnersResult, totalResult] = await Promise.all([
      db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          phone: users.phone,
          avatarUrl: users.avatarUrl,
          createdAt: users.createdAt,
          isActive: users.isActive,
          board: learnerProfiles.board,
          grade: learnerProfiles.grade,
        })
        .from(users)
        .leftJoin(learnerProfiles, eq(users.id, learnerProfiles.userId))
        .where(searchWhere)
        .orderBy(desc(users.createdAt))
        .limit(perPage)
        .offset((page - 1) * perPage),

      db
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(searchWhere),
    ]);

    return {
      learners: learnersResult,
      total: totalResult[0]?.count ?? 0,
      page,
      perPage,
    };
  },

  async create(data: z.infer<typeof createLearnerSchema>, orgId?: string | null) {
    const lowerEmail = data.email.toLowerCase().trim();
    const hobbiesStr = Array.isArray(data.hobbies) ? data.hobbies.join(', ') : data.hobbies?.trim();
    let computedPrivateNote = data.privateNote || '';
    if (hobbiesStr) {
      computedPrivateNote = computedPrivateNote
        ? `${computedPrivateNote}\nHobbies & Interests: ${hobbiesStr}`
        : `Hobbies & Interests: ${hobbiesStr}`;
    }

    const hobbyList = hobbiesStr ? hobbiesStr.split(',').map((h) => h.trim()).filter(Boolean) : [];
    const allTags = [...(data.tags || []), ...hobbyList];

    const [existing] = await db
      .select({
        id: users.id,
        role: users.role,
        name: users.name,
        email: users.email,
        phone: users.phone,
        loginPin: users.loginPin,
      })
      .from(users)
      .where(eq(users.email, lowerEmail))
      .limit(1);

    if (existing) {
      throw new Error('A user with this email already exists.');
    }

    return await db.transaction(async (tx) => {
      const rawPin = data.loginPin || crypto.randomInt(1000, 10000).toString();
      const loginPinHash = await hash(rawPin);
      const tempPassword = crypto.randomBytes(16).toString('base64url');
      const passwordHash = await hash(tempPassword);

      const [newUser] = await tx
        .insert(users)
        .values({
          orgId: orgId ?? null,
          name: data.name,
          email: lowerEmail,
          phone: data.phone,
          role: 'learner',
          loginPin: loginPinHash,
          passwordHash,
        })
        .returning({ id: users.id, email: users.email, name: users.name, phone: users.phone });

      if (!newUser) throw new Error('Failed to create user');

      await tx.insert(learnerProfiles).values({
        userId: newUser.id,
        board: data.board,
        grade: data.grade,
        dob: data.dob ? new Date(data.dob) : undefined,
        privateNote: computedPrivateNote || undefined,
      });

      if (data.parentEmail) {
        await tx.insert(parentProfiles).values({
          learnerId: newUser.id,
          name: data.parentName ?? 'Parent',
          email: data.parentEmail.toLowerCase().trim(),
          phone: data.parentPhone,
        });
      }

      // Save tags and link to learner if provided
      if (allTags.length > 0 && orgId) {
        for (const rawTag of allTags) {
          const tagName = rawTag.trim();
          if (!tagName) continue;

          let [existingTag] = await tx
            .select({ id: tags.id })
            .from(tags)
            .where(and(eq(tags.orgId, orgId), eq(tags.name, tagName)))
            .limit(1);

          if (!existingTag) {
            const [createdTag] = await tx
              .insert(tags)
              .values({
                orgId,
                name: tagName,
                category: 'custom',
                colorHex: '#10b981',
              })
              .returning({ id: tags.id });
            existingTag = createdTag;
          }

          if (existingTag?.id) {
            await tx
              .insert(learnerTags)
              .values({
                tagId: existingTag.id,
                learnerId: newUser.id,
              })
              .catch(() => {});
          }
        }
      }

      return { ...newUser, tempPassword, loginPin: rawPin };
    });
  },

  async findById(id: string, includePrivateNote: boolean = false) {
    const [user] = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        phone: users.phone,
        avatarUrl: users.avatarUrl,
        createdAt: users.createdAt,
        isActive: users.isActive,
        board: learnerProfiles.board,
        grade: learnerProfiles.grade,
        dob: learnerProfiles.dob,
        displayName: learnerProfiles.displayName,
        ...(includePrivateNote ? { privateNote: learnerProfiles.privateNote } : {}),
      })
      .from(users)
      .leftJoin(learnerProfiles, eq(users.id, learnerProfiles.userId))
      .where(and(eq(users.id, id), eq(users.role, 'learner')))
      .limit(1);
    
    return user;
  }
};

