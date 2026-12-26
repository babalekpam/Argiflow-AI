import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import { emailLogs } from "@shared/schema";
import quotaEngine from "./email-quota-engine";

// ============================================================
// Manual email campaigns
// A one-off broadcast the user composes by hand (subject + HTML
// body) and sends to their own leads. Sends go out one recipient
// at a time through the quota engine (server/email-quota-engine),
// which is the platform's proven send path: it checks the monthly
// quota, resolves the From identity from the user's active
// sending domain, sends via postalService (SES first, Postal
// fallback), and records each send in email_sends_log. Every
// campaign send is additionally recorded in email_logs with
// source "campaign" so it shows up in the Delivery Logs tab
// alongside outreach sends.
// ============================================================

const router = Router();

const requireAuth: RequestHandler = (req, res, next) => {
  if (!req.session?.userId) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
};

// Lead statuses as used across the platform (see the lead update
// schema in routes.ts).
const LEAD_STATUSES = ["new", "warm", "hot", "cold", "qualified"] as const;

const audienceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("all") }),
  z.object({ type: z.literal("status"), status: z.enum(LEAD_STATUSES) }),
]);

type Audience = z.infer<typeof audienceSchema>;

const previewSchema = z.object({
  audience: audienceSchema,
});

const sendSchema = z.object({
  name: z.string().trim().min(1).max(200),
  subject: z.string().trim().min(1).max(500),
  htmlBody: z.string().min(1).max(500_000),
  textBody: z.string().max(500_000).optional(),
  audience: audienceSchema,
  testEmail: z.string().trim().email().optional(),
});

const MAX_RECIPIENTS = 10_000;
const SEND_DELAY_MS = 300;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface CampaignRecipient {
  leadId: string;
  email: string;
  name: string;
  firstName: string;
  lastName: string;
  company: string;
}

// There is no standalone suppression table; the platform's record
// of undeliverable addresses is email_logs rows with status
// "bounced". Treat those addresses as suppressed for campaigns.
async function getSuppressedEmails(userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ email: emailLogs.recipientEmail })
    .from(emailLogs)
    .where(and(eq(emailLogs.userId, userId), eq(emailLogs.status, "bounced")));
  return new Set(rows.map(r => (r.email || "").trim().toLowerCase()).filter(Boolean));
}

async function resolveRecipients(
  userId: string,
  audience: Audience,
): Promise<{ recipients: CampaignRecipient[]; skipped: number }> {
  const allLeads = await storage.getLeadsByUser(userId);
  const suppressed = await getSuppressedEmails(userId);
  const seen = new Set<string>();
  const recipients: CampaignRecipient[] = [];
  let skipped = 0;

  for (const lead of allLeads) {
    if (audience.type === "status" && (lead.status || "new") !== audience.status) {
      continue;
    }
    const email = (lead.email || "").trim();
    const key = email.toLowerCase();
    // Skip undeliverable or placeholder addresses (including masked
    // imports like "a***@gmail.com"), previously bounced addresses,
    // and duplicate emails within the audience.
    if (!EMAIL_RE.test(email) || email.includes("*") || suppressed.has(key) || seen.has(key)) {
      skipped++;
      continue;
    }
    seen.add(key);
    const nameParts = (lead.name || "").trim().split(/\s+/).filter(Boolean);
    recipients.push({
      leadId: lead.id,
      email,
      name: lead.name || "",
      firstName: nameParts[0] || "",
      lastName: nameParts.slice(1).join(" "),
      company: lead.company || "",
    });
    if (recipients.length >= MAX_RECIPIENTS) break;
  }

  return { recipients, skipped };
}

function derivePlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

// Mirrors logEmail() in routes.ts so campaign sends land in the
// same email_logs table the Delivery Logs tab reads.
async function logCampaignEmail(data: {
  userId: string;
  leadId?: string | null;
  recipientEmail: string;
  recipientName?: string | null;
  subject: string;
  source: string;
  status: string;
  errorMessage?: string | null;
}) {
  try {
    await db.insert(emailLogs).values({
      userId: data.userId,
      leadId: data.leadId || null,
      recipientEmail: data.recipientEmail,
      recipientName: data.recipientName || null,
      subject: data.subject,
      provider: "ses",
      source: data.source,
      status: data.status,
      errorMessage: data.errorMessage || null,
      sentAt: data.status === "sent" ? new Date() : null,
    });
    return true;
  } catch (err: any) {
    console.error("[EmailCampaign] Failed to log email:", err.message);
    return false;
  }
}

function validationError(res: any, error: z.ZodError) {
  return res.status(400).json({
    error: error.issues
      .map(i => `${i.path.join(".") || "body"}: ${i.message}`)
      .join("; "),
  });
}

router.post("/preview", requireAuth, async (req: any, res) => {
  try {
    const parsed = previewSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);

    const { recipients, skipped } = await resolveRecipients(req.session.userId, parsed.data.audience);
    res.json({ recipientCount: recipients.length, skippedCount: skipped });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/send", requireAuth, async (req: any, res) => {
  try {
    const parsed = sendSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);

    const userId: string = req.session.userId;
    const { name, subject, htmlBody, audience } = parsed.data;
    const plainBody = parsed.data.textBody || derivePlainText(htmlBody);

    // Test send: one email to the given address, nothing else.
    if (parsed.data.testEmail) {
      const result = await quotaEngine.sendEmailWithQuota({
        userId,
        to: parsed.data.testEmail,
        subject,
        htmlBody,
        plainBody,
        tag: "campaign-test",
      });
      const logged = await logCampaignEmail({
        userId,
        recipientEmail: parsed.data.testEmail,
        subject,
        source: "campaign-test",
        status: result.success ? "sent" : "failed",
        errorMessage: result.success ? null : result.error,
      });
      const logError = logged ? undefined : "Failed to save the test email log.";
      if (result.quotaError) {
        return res.status(429).json({ error: result.error, quotaExceeded: true, logged, logError });
      }
      return res.json({ success: result.success, test: true, error: result.error, logged, logError });
    }

    const { recipients, skipped } = await resolveRecipients(userId, audience);
    console.log(
      `[EmailCampaign] "${name}" by user ${userId}: ${recipients.length} recipients, ${skipped} skipped before send`,
    );

    let sent = 0;
    let failed = 0;
    let notSent = 0;
    let logFailures = 0;
    let quotaExceeded = false;

    for (let i = 0; i < recipients.length; i++) {
      const recipient = recipients[i];
      const result = await quotaEngine.sendEmailWithQuota({
        userId,
        to: recipient.email,
        subject,
        htmlBody,
        plainBody,
        tag: "campaign",
        firstName: recipient.firstName,
        lastName: recipient.lastName,
        company: recipient.company,
      });

      if (result.quotaError) {
        // Monthly quota reached mid-campaign: stop and count the
        // remainder as not sent rather than failed.
        quotaExceeded = true;
        notSent = recipients.length - i;
        break;
      }

      if (result.success) {
        sent++;
      } else {
        failed++;
      }
      const logged = await logCampaignEmail({
        userId,
        leadId: recipient.leadId,
        recipientEmail: recipient.email,
        recipientName: recipient.name,
        subject,
        source: "campaign",
        status: result.success ? "sent" : "failed",
        errorMessage: result.success ? null : result.error,
      });

      if (!logged) logFailures++;

      if (SEND_DELAY_MS > 0 && i < recipients.length - 1) {
        await new Promise(r => setTimeout(r, SEND_DELAY_MS));
      }
    }

    console.log(
      `[EmailCampaign] "${name}" finished: sent=${sent} failed=${failed} skipped=${skipped + notSent} quotaExceeded=${quotaExceeded}`,
    );

    res.json({
      success: failed === 0 && !quotaExceeded,
      name,
      sent,
      failed,
      skipped: skipped + notSent,
      quotaExceeded,
      logged: logFailures === 0,
      logError: logFailures ? `Failed to save ${logFailures} campaign email log(s).` : undefined,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
