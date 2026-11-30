import NextAuth from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import Google from 'next-auth/providers/google';
import { z } from 'zod';
import { db } from '@/lib/drizzle';
import { users, parentProfiles } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { verify, hash } from '@node-rs/argon2';
import { config } from '@/config/unifiedConfig';
import { authConfig } from '@/lib/auth.config';
import { authLimiter } from '@/middleware/rateLimiter';

const credentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().optional(),
  pin: z.string().optional(),
});

export const DEMO_ROLES: Record<string, { role: 'learner' | 'educator' | 'parent' | 'admin'; name: string; defaultPin?: string }> = {
  'student@unboundyou.com': { role: 'learner', name: 'Sumit Chourasia', defaultPin: '1234' },
  'educator@unboundyou.com': { role: 'educator', name: 'Dr. Rajesh Kumar' },
  'parent@unboundyou.com': { role: 'parent', name: 'Priya Sharma' },
  'admin@unboundyou.com': { role: 'admin', name: 'Super Admin' },
};

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    // ─── Google SSO (Whitelisted accounts only) ──────────────────────────────
    Google({
      clientId: config.auth.googleClientId!,
      clientSecret: config.auth.googleClientSecret!,
    }),

    // ─── Email + PIN (Learners/Students) or Email + Password (Admins) ────────
    Credentials({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password or PIN', type: 'password' },
        pin: { label: 'PIN', type: 'text' },
      },
      async authorize(credentials) {
        const parsed = credentialsSchema.safeParse(credentials);
        if (!parsed.success) return null;

        const { email, password, pin } = parsed.data;
        const lowerEmail = email.toLowerCase().trim();

        const rl = await authLimiter.limit(`login:${lowerEmail}`);
        if (!rl.success) return null;

        const demoAllowed = config.demo.enabled && !config.isProd;
        const demoConfig = demoAllowed ? DEMO_ROLES[lowerEmail] : undefined;
        const rawInput = (pin || password || (credentials as any).pin || (credentials as any).password || '').trim();

        if (!rawInput) return null;

        let [user] = await db
          .select({
            id: users.id,
            email: users.email,
            name: users.name,
            role: users.role,
            avatarUrl: users.avatarUrl,
            passwordHash: users.passwordHash,
            loginPin: users.loginPin,
            isActive: users.isActive,
          })
          .from(users)
          .where(eq(users.email, lowerEmail))
          .limit(1);

        // Auto-provision demo account if configured and not in production
        if (!user && demoAllowed && demoConfig) {
          const [created] = await db
            .insert(users)
            .values({
              email: lowerEmail,
              name: demoConfig.name,
              role: demoConfig.role,
              loginPin: demoConfig.defaultPin ? await hash(demoConfig.defaultPin) : null,
              isActive: true,
            })
            .returning({
              id: users.id,
              email: users.email,
              name: users.name,
              role: users.role,
              avatarUrl: users.avatarUrl,
              passwordHash: users.passwordHash,
              loginPin: users.loginPin,
              isActive: users.isActive,
            });
          user = created;
        }

        if (!user || !user.isActive) return null;

        // 1. PIN-based check (Primary authentication for Students/Learners or PIN users)
        if (user.loginPin) {
          const trimmedPin = String(user.loginPin).trim();
          let pinValid = false;

          if (trimmedPin.startsWith('$argon2')) {
            try {
              pinValid = await verify(trimmedPin, rawInput);
            } catch {
              pinValid = false;
            }
          } else {
            // Legacy plaintext PIN comparison with seamless Argon2id migration
            pinValid = rawInput === trimmedPin;
            if (pinValid) {
              try {
                const hashedPin = await hash(rawInput);
                await db
                  .update(users)
                  .set({ loginPin: hashedPin, updatedAt: new Date() })
                  .where(eq(users.id, user.id));
              } catch {
                // Non-fatal migration error
              }
            }
          }

          if (pinValid) {
            await db
              .update(users)
              .set({ lastLoginAt: new Date(), updatedAt: new Date() })
              .where(eq(users.id, user.id));

            return {
              id: user.id,
              email: user.email,
              name: user.name,
              role: user.role,
              image: user.avatarUrl,
            };
          }
        }

        // 2. Demo role login bypass (only when demo mode is enabled outside production)
        if (demoAllowed && demoConfig) {
          const validDemo =
            rawInput === '1234' ||
            rawInput === '8128' ||
            rawInput === 'demopassword123' ||
            (demoConfig.defaultPin && rawInput === demoConfig.defaultPin);

          if (validDemo) {
            await db
              .update(users)
              .set({ lastLoginAt: new Date(), updatedAt: new Date() })
              .where(eq(users.id, user.id));

            return {
              id: user.id,
              email: user.email,
              name: user.name,
              role: user.role,
              image: user.avatarUrl,
            };
          }
        }

        // 3. Password hash check (for all user roles registering with password)
        const checkPassword = password || rawInput;
        if (user.passwordHash && checkPassword) {
          try {
            const valid = await verify(user.passwordHash, checkPassword);
            if (valid) {
              await db
                .update(users)
                .set({ lastLoginAt: new Date(), updatedAt: new Date() })
                .where(eq(users.id, user.id));

              return {
                id: user.id,
                email: user.email,
                name: user.name,
                role: user.role,
                image: user.avatarUrl,
              };
            }
          } catch (err) {
            console.error('Password hash verification failed:', err);
          }
        }

        return null;
      },
    }),
  ],
  callbacks: {
    ...authConfig.callbacks,

    // ─── Whitelist enforcement on Google Sign-In ──────────────────────────────
    async signIn({ user, account }) {
      if (account?.provider === 'google') {
        const email = user.email?.toLowerCase().trim();
        if (!email) return false;

        // 1. Check if user already exists in `users`
        const [existingUser] = await db
          .select({ id: users.id, role: users.role, isActive: users.isActive })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);

        if (existingUser) {
          if (!existingUser.isActive) return false;
          return true;
        }

        // 2. Check if parent email is registered in `parent_profiles`
        const [existingParent] = await db
          .select({ id: parentProfiles.id })
          .from(parentProfiles)
          .where(eq(parentProfiles.email, email))
          .limit(1);

        if (existingParent) {
          return true;
        }

        // 3. Allow predefined demo accounts only when demo mode is enabled outside production
        if (config.demo.enabled && !config.isProd && DEMO_ROLES[email]) {
          return true;
        }

        // Email is not in system whitelist -> reject with friendly code
        return '/login?error=NotWhitelisted';
      }
      return true;
    },

    async jwt({ token, user, account }) {
      if (user) {
        token.id = user.id;
        token.role = (user as any).role;
        const avatar = (user as any).image || (user as any).avatarUrl;
        if (avatar) {
          token.picture = avatar;
        }
      }

      // For Google OAuth: sync existing user or provision linked parent
      if (account?.provider === 'google' && token.email) {
        const lowerEmail = token.email.toLowerCase().trim();

        const [existing] = await db
          .select({ id: users.id, role: users.role, avatarUrl: users.avatarUrl, name: users.name })
          .from(users)
          .where(eq(users.email, lowerEmail))
          .limit(1);

        if (existing) {
          token.id = existing.id;
          token.role = existing.role;
          if (token.picture && token.picture !== existing.avatarUrl) {
            await db
              .update(users)
              .set({ avatarUrl: token.picture, updatedAt: new Date() })
              .where(eq(users.id, existing.id));
          } else if (!token.picture && existing.avatarUrl) {
            token.picture = existing.avatarUrl;
          }
          if (!token.name && existing.name) {
            token.name = existing.name;
          }
        } else {
          // Check if whitelisted parent
          const [parentRecord] = await db
            .select({ id: parentProfiles.id, name: parentProfiles.name })
            .from(parentProfiles)
            .where(eq(parentProfiles.email, lowerEmail))
            .limit(1);

          if (parentRecord) {
            try {
              const [newParentUser] = await db
                .insert(users)
                .values({
                  email: lowerEmail,
                  name: parentRecord.name || (token.name as string) || lowerEmail.split('@')[0],
                  avatarUrl: (token.picture as string) || null,
                  role: 'parent',
                  isActive: true,
                })
                .returning({ id: users.id, role: users.role, avatarUrl: users.avatarUrl });

              if (newParentUser) {
                await db
                  .update(parentProfiles)
                  .set({ userId: newParentUser.id })
                  .where(eq(parentProfiles.id, parentRecord.id));

                token.id = newParentUser.id;
                token.role = 'parent';
              }
            } catch (err) {
              console.error('Error provisioning whitelisted parent user:', err);
            }
          }
        }
      }

      // Fallback: If token.picture is missing but we have an email, retrieve from DB
      if (!token.picture && token.email) {
        try {
          const [u] = await db
            .select({ avatarUrl: users.avatarUrl, name: users.name })
            .from(users)
            .where(eq(users.email, token.email.toLowerCase().trim()))
            .limit(1);
          if (u?.avatarUrl) {
            token.picture = u.avatarUrl;
          }
          if (!token.name && u?.name) {
            token.name = u.name;
          }
        } catch {
          // ignore
        }
      }

      if (!token.role || !token.id) {
        return null;
      }

      return token;
    },

    async session({ session, token }) {
      if (!token || !token.id || !token.role) {
        throw new Error('Unauthorized: missing session role');
      }
      session.user.id = token.id as string;
      (session.user as any).role = token.role;
      const avatar = (token.picture as string) || (token as any).avatarUrl;
      if (avatar) {
        session.user.image = avatar;
      }
      if (token.name) {
        session.user.name = token.name as string;
      }
      if (token.email) {
        session.user.email = token.email as string;
      }
      return session;
    },
  },
});
