import fs from 'node:fs';
import nodemailer from 'nodemailer';
import { getSmtpCredentials } from '../db/database.js';
import type { ApplicationPack, CandidateProfile, JobPosting } from '../../../shared/types.js';

export async function applyViaEmail(
  job: JobPosting,
  profile: CandidateProfile,
  pack: ApplicationPack,
): Promise<{ status: 'submitted' | 'ready_for_manual_submit'; log: string }> {
  const smtp = getSmtpCredentials();
  if (!job.applyEmail) {
    return {
      status: 'ready_for_manual_submit',
      log: 'אין כתובת מייל להגשה במשרה זו.',
    };
  }

  if (!smtp.host || !smtp.user || !smtp.pass) {
    return {
      status: 'ready_for_manual_submit',
      log: `זוהה מייל הגשה (${job.applyEmail}), אך הגדרות SMTP לא הוגדרו. ניתן לשלוח ישירות מתוך חבילת ההגשה.`,
    };
  }

  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465,
    auth: {
      user: smtp.user,
      pass: smtp.pass,
    },
  });

  const attachments =
    pack.tailoredCvPdfPath && fs.existsSync(pack.tailoredCvPdfPath)
      ? [{ filename: `${profile.fullName || 'CV'}_${job.company}.pdf`, path: pack.tailoredCvPdfPath }]
      : [];

  await transporter.sendMail({
    from: smtp.from || smtp.user,
    to: job.applyEmail,
    subject: `Application: ${job.title} - ${profile.fullName || 'Candidate'}`,
    text: pack.coverLetter,
    attachments,
  });

  return {
    status: 'submitted',
    log: `המועמדות נשלחה בהצלחה במייל אל ${job.applyEmail} עם קו"ח מותאמים ומכתב מקדים.`,
  };
}
