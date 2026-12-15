"use client";

import { useState } from "react";
import { Share2 } from "lucide-react";
import { toast } from "sonner";
import {
  shareAnalysis,
  unshareAnalysis,
  shareCostDecision,
  unshareCostDecision,
} from "@/lib/api";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import ShareModal from "./ShareModal";

type ShareButtonProps = { analysisId: string } & (
  | { kind?: "analysis"; initialShared?: boolean; initialShareUrl?: string | null }
  | { kind: "cost"; shareUrl: string | null; onShareChange: (url: string | null) => void }
);

export default function ShareButton(props: ShareButtonProps) {
  const { analysisId, kind = "analysis" } = props;
  const isCost = props.kind === "cost";
  const [analysis, setAnalysis] = useState({
    shared: !isCost && !!props.initialShared,
    url: isCost ? null : props.initialShareUrl ?? null,
  });
  const shareUrl = isCost ? props.shareUrl : analysis.url;
  const isShared = isCost ? !!shareUrl : analysis.shared;
  const [loading, setLoading] = useState(false);
  const [modalUrl, setModalUrl] = useState<string | null>(null);

  function update(url: string | null) {
    if (isCost) props.onShareChange(url);
    else setAnalysis({ shared: !!url, url });
    setModalUrl(url);
  }

  async function handleShare() {
    setLoading(true);
    try {
      const result = isCost
        ? await shareCostDecision(analysisId)
        : await shareAnalysis(analysisId);
      update(result.share_url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to share");
    } finally {
      setLoading(false);
    }
  }

  async function handleRevoke() {
    setLoading(true);
    try {
      if (isCost) await unshareCostDecision(analysisId);
      else await unshareAnalysis(analysisId);
      update(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to revoke share");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      {!isShared ? (
        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          onClick={handleShare}
        >
          {!loading && <Share2 />}
          Share
        </Button>
      ) : (
        <div className="flex items-center gap-2">
          <StatusBadge tone="pass" label="Shared" size="sm" />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setModalUrl(shareUrl)}
          >
            Copy link
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-fail hover:text-fail"
            loading={loading}
            onClick={handleRevoke}
          >
            Revoke
          </Button>
        </div>
      )}

      {shareUrl && modalUrl === shareUrl && (
        <ShareModal
          shareUrl={shareUrl}
          onClose={() => setModalUrl(null)}
          kind={kind}
        />
      )}
    </>
  );
}
