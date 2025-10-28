import { PrismaClient } from '@prisma/client';

// Create a single Prisma Client instance with logging
const prisma = new PrismaClient({
  log: ['error', 'warn'],
});

console.log('✅ Prisma Client initialized');

export default prisma;

