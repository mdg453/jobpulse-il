import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { paths } from '../config.js';
import {
  addChatMessage,
  answerClarifyingQuestion,
  clearChatMessages,
  getChatMessages,
  getClarifyingQuestions,
  getProfile,
  replaceClarifyingQuestions,
  saveProfile,
} from '../db/database.js';
import { extractTextFromCv } from '../services/cvParser.js';
import {
  applyQuestionAnswerToProfile,
  continueInterviewChat,
  parseCvAndFindGaps,
} from '../services/geminiService.js';
import type { CandidateProfile } from '../../../shared/types.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

export const profileRouter = Router();

profileRouter.get('/', (_req, res) => {
  res.json({
    profile: getProfile(),
    questions: getClarifyingQuestions(),
    chat: getChatMessages(),
  });
});

profileRouter.post('/upload-cv', upload.single('cv'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'יש לבחור קובץ קורות חיים (PDF / DOCX / TXT).' });
      return;
    }

    fs.mkdirSync(paths.uploadsDir, { recursive: true });
    const safeName = `${Date.now()}_${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    fs.writeFileSync(path.join(paths.uploadsDir, safeName), file.buffer);

    const parsedText = await extractTextFromCv(file.buffer, file.originalname, file.mimetype);
    const { profile, questions, usedFallback } = await parseCvAndFindGaps(
      parsedText.text,
      file.originalname,
      parsedText.language,
    );

    const savedProfile = saveProfile(profile);
    const savedQuestions = replaceClarifyingQuestions(questions);
    clearChatMessages();

    const greeting = addChatMessage({
      id: uuidv4(),
      role: 'assistant',
      content: usedFallback
        ? `קראתי את קורות החיים שלך (${file.originalname}). הכנתי ${savedQuestions.length} שאלות השלמה למידע שחסר בקו"ח. לתובנות AI מתקדמות, הוסף מפתח Gemini API בהגדרות.`
        : `קראתי וניתחתי את קורות החיים שלך (${file.originalname})! זיהיתי ${savedProfile.skills.length} מיומנויות מרכזיות. הכנתי לך ${savedQuestions.length} שאלות קצרות רק על דברים שלא הופיעו בקו"ח — אפשר לענות למעלה או לכתוב לי כאן בחופשיות מה חשוב לך במשרה הבאה.`,
      createdAt: new Date().toISOString(),
    });

    res.json({
      profile: savedProfile,
      questions: savedQuestions,
      chat: [greeting],
      usedFallback,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'שגיאה בקריאת קובץ קורות החיים',
    });
  }
});

profileRouter.put('/', (req, res) => {
  const current = getProfile();
  if (!current) {
    res.status(404).json({ error: 'טרם הועלו קורות חיים.' });
    return;
  }
  const incoming = req.body as Partial<CandidateProfile>;
  const updated = saveProfile({
    ...current,
    ...incoming,
    preferences: {
      ...current.preferences,
      ...(incoming.preferences || {}),
    },
  });
  res.json({ profile: updated });
});

profileRouter.post('/questions/:id/answer', (req, res) => {
  const profile = getProfile();
  if (!profile) {
    res.status(404).json({ error: 'טרם הועלו קורות חיים.' });
    return;
  }
  const answer = String(req.body?.answer ?? '').trim();
  if (!answer) {
    res.status(400).json({ error: 'יש להזין תשובה.' });
    return;
  }

  const question = answerClarifyingQuestion(req.params.id, answer);
  if (!question) {
    res.status(404).json({ error: 'השאלה לא נמצאה.' });
    return;
  }

  const updatedProfile = saveProfile(applyQuestionAnswerToProfile(profile, question.fieldKey, answer));
  res.json({
    question,
    questions: getClarifyingQuestions(),
    profile: updatedProfile,
  });
});

profileRouter.post('/questions/bulk-answer', (req, res) => {
  let profile = getProfile();
  if (!profile) {
    res.status(404).json({ error: 'טרם הועלו קורות חיים.' });
    return;
  }

  const answers = (req.body?.answers || {}) as Record<string, string>;
  for (const [id, ans] of Object.entries(answers)) {
    const clean = String(ans || '').trim();
    if (!clean) continue;
    const q = answerClarifyingQuestion(id, clean);
    if (q) {
      profile = applyQuestionAnswerToProfile(profile, q.fieldKey, clean);
    }
  }

  const saved = saveProfile(profile);
  res.json({
    profile: saved,
    questions: getClarifyingQuestions(),
  });
});

profileRouter.post('/chat', async (req, res) => {
  try {
    const profile = getProfile();
    if (!profile) {
      res.status(400).json({ error: 'העלה קורות חיים קודם כדי להתחיל את שיחת האפיון.' });
      return;
    }

    const message = String(req.body?.message || '').trim();
    if (!message) {
      res.status(400).json({ error: 'הודעה ריקה.' });
      return;
    }

    addChatMessage({
      id: uuidv4(),
      role: 'user',
      content: message,
      createdAt: new Date().toISOString(),
    });

    const questions = getClarifyingQuestions();
    const history = getChatMessages();
    const { replyHe, updatedProfile } = await continueInterviewChat(profile, questions, history, message);

    const savedProfile = saveProfile(updatedProfile);
    const assistantMsg = addChatMessage({
      id: uuidv4(),
      role: 'assistant',
      content: replyHe,
      createdAt: new Date().toISOString(),
    });

    res.json({
      profile: savedProfile,
      reply: assistantMsg,
      chat: getChatMessages(),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'שגיאה בשיחה מול הסוכן',
    });
  }
});
