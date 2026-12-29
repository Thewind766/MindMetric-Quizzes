const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { GoogleGenAI, Type } = require('@google/genai');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;

// Simple JSON storage for 5-slot referrals
const DB_FILE = path.join(__dirname, 'referrals.json');
function loadReferrals() {
  if (!fs.existsSync(DB_FILE)) return {};
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch { return {}; }
}
function saveReferrals(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

// 1. GENERATE 30 AI QUESTIONS BY TOPIC & GENDER
app.post('/api/generate-questions', async (req, res) => {
  const { topic, gender, isNigeria } = req.body;
  const regionContext = isNigeria ? "a modern Nigerian context" : "a relatable international/global context";

  const topicPrompts = {
    iq: "logical reasoning, math patterns, riddles, and critical thinking",
    marriage: `emotional maturity, conflict resolution, finances, family values, and marriage readiness in ${regionContext}`,
    job: `workplace ethics, interview skills, problem-solving, teamwork, and career readiness in ${regionContext}`,
    religion: "faith consistency, moral integrity, spiritual discipline, values, and compassion across worldviews"
  };

  const selectedFocus = topicPrompts[topic] || topicPrompts.iq;
  const prompt = `Generate 30 unique, engaging multiple-choice assessment questions about ${selectedFocus}.
  Tailor the scenarios, perspective, and phrasing specifically for a ${gender} respondent.
  Each question must have exactly 4 distinct options and 1 clearly best/correct answer (index 0 to 3).`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: prompt,
      config: {
        temperature: 0.9,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              q: { type: Type.STRING },
              opts: { type: Type.ARRAY, items: { type: Type.STRING } },
              ans: { type: Type.INTEGER }
            },
            required: ["q", "opts", "ans"]
          }
        }
      }
    });

    const questions = JSON.parse(response.text);
    if (!Array.isArray(questions) || questions.length < 10) throw new Error("Incomplete set");
    res.json({ success: true, questions: questions.slice(0, 30) });
  } catch (error) {
    res.status(500).json({ success: false, message: "Switching to offline bank." });
  }
});

// 2. VERIFY PAYSTACK PAYMENT + CREDIT REFERRER (2 OUT OF 5 = FULL REFUND)
app.post('/api/verify-certificate', async (req, res) => {
  const { reference, name, age, gender, topic, score, total, referredBy } = req.body;

  try {
    const response = await axios.get(
      `https://paystack.co{encodeURIComponent(reference)}`,
      { headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}` } }
    );

    const data = response.data.data;

    if (data.status === 'success' && data.currency === 'NGN' && data.amount >= 20000) {
      const db = loadReferrals();

      const cleanPrefix = name.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 5) || 'MMQ';
      const userRefCode = cleanPrefix + Math.floor(100 + Math.random() * 900);
      if (!db[userRefCode]) {
        db[userRefCode] = { owner: name, paidCount: 0, maxSlots: 5, claimed: false, payoutDetails: "" };
      }

      if (referredBy && db[referredBy] && referredBy !== userRefCode && db[referredBy].paidCount < 5) {
        db[referredBy].paidCount += 1;
      }

      saveReferrals(db);

      const pct = Math.round((score / total) * 100);
      const rating = pct >= 80 ? "Exceptional" : pct >= 50 ? "Above Average" : "Developing";
      const certId = "MMQ-" + Date.now().toString().slice(-6);

      return res.json({
        unlocked: true,
        myRefCode: userRefCode,
        certificate: {
          certId,
          name,
          age,
          gender: gender.toUpperCase(),
          topic,
          scoreText: `Score: ${pct}% (${rating})`,
          date: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
        }
      });
    } else {
      return res.status(400).json({ unlocked: false, message: "Payment verification failed." });
    }
  } catch (error) {
    return res.status(500).json({ unlocked: false, message: "Server error verifying payment." });
  }
});

// 3. CHECK REFERRAL PROGRESS
app.get('/api/referral-status/:code', (req, res) => {
  const code = (req.params.code || '').toUpperCase().trim();
  const db = loadReferrals();
  if (!db[code]) {
    return res.status(404).json({ found: false, message: "Referral code not found." });
  }
  res.json({
    found: true,
    owner: db[code].owner,
    paidCount: db[code].paidCount,
    maxSlots: 5,
    claimed: db[code].claimed
  });
});

// 4. CLAIM FULL ₦200 REFUND AFTER 2 PAID REFERRALS
app.post('/api/claim-reward', (req, res) => {
  const { code, payoutDetails } = req.body;
  const cleanCode = (code || '').toUpperCase().trim();
  const db = loadReferrals();

  if (!db[cleanCode]) return res.status(404).json({ success: false, message: "Invalid code." });
  if (db[cleanCode].paidCount < 2) {
    return res.status(400).json({ success: false, message: "You need at least 2 certified friends out of 5 to get your ₦200 back." });
  }
  if (db[cleanCode].claimed) {
    return res.status(400).json({ success: false, message: "Refund already claimed for this code." });
  }

  db[cleanCode].claimed = true;
  db[cleanCode].payoutDetails = payoutDetails;
  saveReferrals(db);

  console.log(`REFUND CLAIMED: Code=${cleanCode}, User=${db[cleanCode].owner}, Payout=${payoutDetails}`);
  res.json({ success: true, message: "₦200 refund request submitted! Your money will be sent shortly." });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`MindMetric Quizzes running on port ${PORT}`));
