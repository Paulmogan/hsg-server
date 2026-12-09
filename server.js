import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { query } from "./db.js";
import { imgDir } from "./uploadPaths.js";
import authRoutes from "./routes/auth.js";
import publicRoutes from "./routes/public.js";
import sellerRoutes from "./routes/seller.js";
import salesRoutes from "./routes/sales.js";
import orderRoutes from "./routes/orders.js";
import communityRoutes from "./routes/community.js";
import wishlistRoutes from "./routes/wishlist.js";
import contactRoutes from "./routes/contact.js";
import adminRoutes from "./routes/admin.js";
import adminMessageRoutes from "./routes/adminMessages.js";

const app = express();
app.set("trust proxy", 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({ origin: process.env.CLIENT_URL, exposedHeaders: ["Content-Disposition"] }));
app.use(express.json({ limit: "1mb" }));
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, max: 50 }));
app.use("/uploads/images", express.static(imgDir, { maxAge: "7d" }));

app.get("/api/health", async (req, res) => {
  try {
    await query("SELECT 1");
    res.json({ success: true, message: "Hamza Gamer 254 backend is running", database: "connected" });
  } catch {
    res.status(500).json({ success: false, message: "Database not reachable" });
  }
});
app.use("/api/auth", authRoutes);
app.use("/api/public", publicRoutes);
app.use("/api/seller", sellerRoutes);
app.use("/api/sales", salesRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/community", communityRoutes);
app.use("/api/wishlist", wishlistRoutes);
app.use("/api/contact", contactRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/admin", adminMessageRoutes);

// Newsletter signup
app.post('/api/newsletter', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Valid email required' });
    }
    await query('INSERT INTO newsletter (email) VALUES ($1) ON CONFLICT (email) DO NOTHING', [email]);
    res.json({ success: true, message: 'Thank you for subscribing!' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

app.use((req, res) => res.status(404).json({ success: false, message: "API endpoint not found" }));

const port = process.env.PORT || 5000;
app.listen(port, () => console.log("Server listening on port " + port));
