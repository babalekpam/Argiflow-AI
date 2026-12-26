import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Mail, Send, Loader2, Check, ImagePlus, Users } from "lucide-react";

const STATUS_OPTIONS = [
  { value: "all", label: "All leads" },
  { value: "new", label: "New" },
  { value: "warm", label: "Warm" },
  { value: "hot", label: "Hot" },
  { value: "cold", label: "Cold" },
  { value: "qualified", label: "Qualified" },
] as const;

interface SendSummary {
  success: boolean;
  sent: number;
  failed: number;
  skipped: number;
  quotaExceeded: boolean;
}

export default function EmailCampaignsPage() {
  const [dialog, setDialog] = useState<"test" | "campaign" | null>(null);
  const [testEmail, setTestEmail] = useState("info@track-med.com");
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [audienceChoice, setAudienceChoice] = useState<string>("all");
  const [testResult, setTestResult] = useState<string | null>(null);
  const [sendSummary, setSendSummary] = useState<SendSummary | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  const audience = audienceChoice === "all"
    ? { type: "all" as const }
    : { type: "status" as const, status: audienceChoice };

  const { data: preview, isLoading: previewLoading } = useQuery<{ recipientCount: number; skippedCount: number }>({
    queryKey: ["/api/email-campaigns/preview", audienceChoice],
    queryFn: async () => {
      const res = await apiRequest("POST", "/api/email-campaigns/preview", { audience });
      return res.json();
    },
  });

  const recipientCount = preview?.recipientCount ?? 0;

  const testMutation = useMutation({
    mutationFn: async (testEmail: string) => {
      const res = await apiRequest("POST", "/api/email-campaigns/send", {
        name: name || "Test campaign",
        subject,
        htmlBody: body,
        audience,
        testEmail,
      });
      return res.json();
    },
    onSuccess: (data) => {
      setTestResult(data.success ? "sent" : data.error || "Test send failed");
    },
    onError: (err: any) => setTestResult(err.message),
  });

  const sendMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/email-campaigns/send", {
        name,
        subject,
        htmlBody: body,
        audience,
      });
      return res.json();
    },
    onSuccess: (data) => {
      setSendSummary(data);
      queryClient.invalidateQueries({ queryKey: ["/api/email/quota"] });
      queryClient.invalidateQueries({ queryKey: ["/api/email-logs"] });
      queryClient.invalidateQueries({ queryKey: ["/api/email-logs/stats"] });
    },
    onError: (err: any) => setSendError(err.message),
  });

  const insertImage = () => {
    const url = imageUrl.trim();
    if (!url) return;
    const img = `<p style="margin:0 0 16px;"><img src="${url}" alt="" style="max-width:600px;width:100%;display:block;" /></p>\n`;
    setBody(prev => img + prev);
  };

  const handleTest = () => {
    const addr = testEmail.trim();
    if (!addr) return;
    setDialog(null);
    setTestResult(null);
    testMutation.mutate(addr);
  };

  const handleSend = () => {
    if (!recipientCount) return;
    setDialog(null);
    setSendSummary(null);
    setSendError(null);
    sendMutation.mutate();
  };

  const canSend = !!name.trim() && !!subject.trim() && !!body.trim() && recipientCount > 0 && !sendMutation.isPending;
  const canTest = !!subject.trim() && !!body.trim() && !testMutation.isPending;

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white flex items-center gap-2" data-testid="text-campaign-title">
          <Mail className="w-6 h-6 text-sky-400" />
          Email Campaigns
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Compose one email and send it to your leads. Each recipient gets their own individual email from your sending domain.
        </p>
      </div>

      <Card className="bg-slate-800/60 border-slate-700">
        <CardHeader>
          <CardTitle className="text-base text-white">Create Email Campaign</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Input
            placeholder="Campaign name (for your reference)"
            value={name}
            onChange={e => setName(e.target.value)}
            className="bg-slate-700/50 border-slate-600 text-white placeholder:text-slate-500"
            data-testid="input-campaign-name"
          />
          <Input
            placeholder="Subject"
            value={subject}
            onChange={e => setSubject(e.target.value)}
            className="bg-slate-700/50 border-slate-600 text-white placeholder:text-slate-500"
            data-testid="input-campaign-subject"
          />
          <div className="flex gap-2">
            <Input
              placeholder="Card image URL (https://...)"
              value={imageUrl}
              onChange={e => setImageUrl(e.target.value)}
              className="bg-slate-700/50 border-slate-600 text-white placeholder:text-slate-500"
              data-testid="input-campaign-image-url"
            />
            <Button
              type="button"
              variant="outline"
              onClick={insertImage}
              disabled={!imageUrl.trim()}
              className="border-slate-600 text-slate-200 shrink-0"
              data-testid="button-insert-image"
            >
              <ImagePlus className="w-4 h-4 mr-2" /> Insert image at top
            </Button>
          </div>
          <Textarea
            placeholder={"Email body. HTML is accepted, for example:\n<p>Your message here</p>"}
            value={body}
            onChange={e => setBody(e.target.value)}
            rows={10}
            className="bg-slate-700/50 border-slate-600 text-white placeholder:text-slate-500 resize-y font-mono text-sm"
            data-testid="input-campaign-body"
          />

          <div className="flex flex-wrap items-center gap-3">
            <div className="w-56">
              <Select value={audienceChoice} onValueChange={setAudienceChoice}>
                <SelectTrigger className="bg-slate-700/50 border-slate-600 text-white" data-testid="select-campaign-audience">
                  <SelectValue placeholder="Audience" />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <span className="text-sm text-slate-300 flex items-center gap-1" data-testid="text-recipient-count">
              <Users className="w-4 h-4 text-sky-400" />
              {previewLoading
                ? "Counting recipients..."
                : `${recipientCount.toLocaleString()} recipient${recipientCount === 1 ? "" : "s"}`}
              {preview && preview.skippedCount > 0 && (
                <span className="text-slate-500">({preview.skippedCount.toLocaleString()} skipped: invalid or previously bounced)</span>
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setTestEmail("info@track-med.com");
                setDialog("test");
              }}
              disabled={!canTest}
              className="border-slate-600 text-slate-200"
              data-testid="button-send-test"
            >
              {testMutation.isPending ? (
                <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Sending test...</>
              ) : (
                <><Mail className="w-4 h-4 mr-2" /> Send test to my email</>
              )}
            </Button>
            <Button
              type="button"
              onClick={() => setDialog("campaign")}
              disabled={!canSend}
              className="bg-sky-500 hover:bg-sky-600 text-white"
              data-testid="button-send-campaign"
            >
              {sendMutation.isPending ? (
                <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Sending...</>
              ) : (
                <><Send className="w-4 h-4 mr-2" /> Send campaign</>
              )}
            </Button>
            {testResult === "sent" && (
              <span className="text-sm text-emerald-400 font-medium flex items-center gap-1" data-testid="text-test-success">
                <Check className="w-4 h-4" /> Test email sent
              </span>
            )}
            {testResult && testResult !== "sent" && (
              <span className="text-sm text-red-400 font-medium" data-testid="text-test-error">{testResult}</span>
            )}
          </div>

          {sendSummary && (
            <div className="rounded-lg border border-slate-600 bg-slate-700/30 p-4 text-sm text-slate-200" data-testid="text-send-summary">
              Campaign finished: {sendSummary.sent.toLocaleString()} sent, {sendSummary.failed.toLocaleString()} failed, {sendSummary.skipped.toLocaleString()} skipped.
              {sendSummary.quotaExceeded && (
                <span className="text-amber-400"> Monthly quota was reached, so the remaining recipients were not sent. Upgrade your plan or wait for the reset to send to the rest.</span>
              )}
              <span className="text-slate-400"> Per-recipient results are in the Delivery Logs tab.</span>
            </div>
          )}
          {sendError && (
            <p className="text-sm text-red-400 font-medium" data-testid="text-send-error">{sendError}</p>
          )}
          {sendMutation.isPending && (
            <p className="text-sm text-slate-400">Sending one email at a time. Large campaigns take a few minutes, keep this tab open.</p>
          )}
        </CardContent>
      </Card>
      <Dialog open={dialog !== null} onOpenChange={open => { if (!open) setDialog(null); }}>
        <DialogContent className="bg-slate-800 border-slate-700 text-white">
          <DialogHeader>
            <DialogTitle>{dialog === "test" ? "Send test email" : "Send campaign"}</DialogTitle>
            <DialogDescription className="text-slate-300">
              {dialog === "test"
                ? "Enter the email address for this test."
                : `Send "${name}" to ${recipientCount} recipient${recipientCount === 1 ? "" : "s"} now? This cannot be undone.`}
            </DialogDescription>
          </DialogHeader>
          {dialog === "test" && (
            <Input
              type="email"
              aria-label="Test email address"
              value={testEmail}
              onChange={e => setTestEmail(e.target.value)}
              className="bg-slate-700/50 border-slate-600 text-white"
            />
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            {dialog === "test" ? (
              <Button type="button" disabled={!canTest || !testEmail.trim()} onClick={handleTest}>Send test</Button>
            ) : (
              <Button type="button" disabled={!canSend} onClick={handleSend}>Send</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
