import 'dotenv/config'
import { PrismaClient } from '../generated/prisma/client/index.js'
import { PrismaPg } from '@prisma/adapter-pg'
import pg from 'pg'

const { Pool } = pg

const globalForPrisma = globalThis

const pool = globalForPrisma.pool ?? new Pool({
  connectionString: process.env.DATABASE_URL,
})

const adapter = new PrismaPg(pool)

export const prisma = globalForPrisma.prisma ?? new PrismaClient({
  adapter,
  // ponytail: 20s cubre N+1 de createSale con RTT alto (VPS EU → Supabase US-West); bajar cuando el servidor esté cerca de la DB.
  transactionOptions: {
    maxWait: 10_000,
    timeout: 20_000,
  },
})

globalForPrisma.pool = pool
globalForPrisma.prisma = prisma

export default prisma