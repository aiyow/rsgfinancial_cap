import "dotenv/config";
import bcrypt from "bcrypt";
import pool from "../config/db.js";
import { readSuperAdminSeed, seedSuperAdmin } from "./superAdminSeed.js";

async function seedUsers() {
  const users = [
    {
      fullName: "System Admin",
      email: process.env.SEED_ADMIN_EMAIL,
      password: process.env.SEED_ADMIN_PASSWORD,
      role: "ADMIN",
    },
    {
      fullName: "Billing Associate",
      email: process.env.SEED_COLLECTOR_EMAIL,
      password: process.env.SEED_COLLECTOR_PASSWORD,
      role: "COLLECTOR",
    },
  ];

  const missingVariables = users.flatMap((user) => {
    const missing = [];

    if (!user.email) missing.push(`${user.role} email`);
    if (!user.password) missing.push(`${user.role} password`);

    return missing;
  });

  if (missingVariables.length > 0) {
    console.error(
      `Missing seed configuration: ${missingVariables.join(", ")}. ` +
        "Add the SEED_* values to .env before running npm run seed."
    );
    await pool.end();
    process.exitCode = 1;
    return;
  }

  let client;
  try {
    const superAdmin = readSuperAdminSeed();
    if (superAdmin && users.some(user => user.email.trim().toLowerCase() === superAdmin.email)) {
      throw new Error("Choose a separate email address for the Super Admin account.");
    }

    client = await pool.connect();
    await client.query("BEGIN");
    const messages = [];
    for (const user of users) {
      const existingUser = await client.query(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1)",
        [user.email]
      );

      if (existingUser.rows.length > 0) {
        messages.push(`${user.role} already exists: ${user.email}`);
        continue;
      }

      const passwordHash = await bcrypt.hash(user.password, 12);

      await client.query(
        `INSERT INTO users (full_name, email, password_hash, role, email_verified)
         VALUES ($1, $2, $3, $4, TRUE)`,
        [
          user.fullName,
          user.email.toLowerCase(),
          passwordHash,
          user.role,
        ]
      );

      messages.push(`${user.role} created: ${user.email}`);
    }
    if (superAdmin) messages.push(await seedSuperAdmin(client, superAdmin));
    await client.query("COMMIT");
    for (const message of messages) console.log(message);
  } catch (error) {
    await client?.query("ROLLBACK").catch(() => {});
    console.error("Seeding error:", error.message);
    process.exitCode = 1;
  } finally {
    client?.release();
    await pool.end();
  }
}

await seedUsers();
