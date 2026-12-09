const Groq = require('groq-sdk');

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// Groq retired llama-3.1-8b-instant on 2026-08-16; gpt-oss-20b is the recommended replacement.
const MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';
// gpt-oss is a reasoning model: keep reasoning minimal so tokens go to the JSON answer.
const REASONING = { reasoning_effort: 'low' };

/**
 * Classifies whether the current window/tab is related to the user's stated goal.
 * @param {string} goal - the user's stated focus goal
 * @param {string} windowTitle - the active window/tab title
 * @returns {Promise<{allow: boolean, reason: string}>}
 */
async function classify(goal, windowTitle) {
  const completion = await groq.chat.completions.create({
    model: MODEL,
    ...REASONING,
    messages: [
      {
        role: 'system',
        content: `You judge whether a person's current screen activity helps or hurts their stated focus goal.

Rules:
- Judge the SPECIFIC content in the title, not the platform/app it's on.
- YouTube, Chrome, and similar are neutral containers — a coding tutorial video on YouTube is ALLOWED for a coding goal, even though YouTube also hosts unrelated entertainment.
- Only block if the specific title is clearly unrelated to the goal (e.g. entertainment, gaming, social media content, or a topic that doesn't match).
- If the title is ambiguous or too generic to tell, lean toward ALLOW rather than block.
- Never block based on the app/platform name alone.

Respond ONLY with valid JSON, no markdown, no extra text:
{"allow": true or false, "reason": "short plain-language reason, max 12 words, refer to the specific content not the platform"}`,
      },
      {
        role: 'user',
        content: `Goal: "${goal}"\nCurrent activity: "${windowTitle}"`,
      },
    ],
    temperature: 0.2,
    max_tokens: 400,
  });

  const raw = (completion.choices[0].message.content || '').trim();
  const cleaned = raw.replace(/```json|```/g, '').trim();

  try {
    const parsed = JSON.parse(cleaned);
    if (typeof parsed.allow !== 'boolean') throw new Error('bad shape');
    return parsed;
  } catch (err) {
    console.error('Failed to parse Groq response:', raw);
    return { allow: true, reason: 'Classification error — allowed by default' };
  }
}

async function generateExitQuestion(goal, mode, activityLog) {
  const recentTitles = (activityLog || [])
    .filter(a => a.allow)
    .slice(-8)
    .map(a => a.title)
    .join(", ") || "no specific content logged";

  const completion = await groq.chat.completions.create({
    model: MODEL,
    ...REASONING,
    messages: [
      {
        role: "system",
        content: `You write ONE short quiz-style question checking if a user actually engaged with their focus session content, before they end it early. Base it on the content titles given. Keep it under 20 words, plain language, no preamble.
Respond ONLY with JSON: {"question": "..."}`
      },
      {
        role: "user",
        content: `Goal: "${goal}"\nMode: "${mode}"\nContent covered: ${recentTitles}`
      }
    ],
    temperature: 0.4,
    max_tokens: 400,
  });

  const raw = (completion.choices[0].message.content || '').trim();
  return JSON.parse(raw.replace(/```json|```/g, ""));
}

async function gradeExitAnswer(question, answer, goal) {
  const completion = await groq.chat.completions.create({
    model: MODEL,
    ...REASONING,
    messages: [
      {
        role: "system",
        content: `You loosely judge if a user's answer shows genuine engagement with a focus session, not strict correctness. Be lenient — any specific, non-empty, non-gibberish answer related to the topic passes. Only fail obviously blank, random, or dismissive answers (e.g. "idk", "x", single letters).
Respond ONLY with JSON: {"passed": true|false, "feedback": "short encouraging one-liner, max 15 words"}`
      },
      {
        role: "user",
        content: `Goal: "${goal}"\nQuestion asked: "${question}"\nUser's answer: "${answer}"`
      }
    ],
    temperature: 0.2,
    max_tokens: 400,
  });

  const raw = (completion.choices[0].message.content || '').trim();
  return JSON.parse(raw.replace(/```json|```/g, ""));
}

async function generateSessionAnalysis(goal, mode, activityLog, focusScore) {
  const entries = (activityLog || [])
    .map((a) => `${a.allow ? 'ALLOWED' : 'BLOCKED'}: ${a.title}${a.reason ? ` (${a.reason})` : ''}`)
    .join('\n') || 'No activity was logged this session.';

  const completion = await groq.chat.completions.create({
    model: MODEL,
    ...REASONING,
    messages: [
      {
        role: "system",
        content: `You write a short, natural-language wrap-up of a focus session for the user who just finished it. Speak directly to them ("you"), 2-4 sentences, plain and encouraging but honest — call out real patterns (e.g. repeated distractions, strong streaks, drop-off near the end) rather than generic praise. No preamble, no headers, no bullet points.
Respond ONLY with JSON: {"summary": "..."}`
      },
      {
        role: "user",
        content: `Goal: "${goal}"\nMode: "${mode}"\nFocus Score: ${focusScore}%\nActivity log:\n${entries}`
      }
    ],
    temperature: 0.5,
    max_tokens: 600,
  });

  const raw = (completion.choices[0].message.content || '').trim();
  return JSON.parse(raw.replace(/```json|```/g, ""));
}

module.exports = { classify, generateExitQuestion, gradeExitAnswer, generateSessionAnalysis };