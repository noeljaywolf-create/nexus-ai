
import { pool } from "./db.js";

async function testDatabase() {
  try {
    const result = await pool.query(
      "SELECT NOW() AS server_time"
    );

    console.log("Database connected!");
    console.log(result.rows[0]);
  } catch (error) {
    console.error("Database connection failed:", error);
  } finally {
    await pool.end();
  }
}

testDatabase();
