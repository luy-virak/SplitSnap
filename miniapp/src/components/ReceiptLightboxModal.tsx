import { X, ReceiptText } from "lucide-react";
import { resolveMediaUrl } from "../lib/api";

interface ReceiptLightboxModalProps {
  open: boolean;
  imageUrl: string | null;
  merchantName: string | null;
  onClose: () => void;
}

export function ReceiptLightboxModal({
  open,
  imageUrl,
  merchantName,
  onClose,
}: ReceiptLightboxModalProps) {
  if (!open) return null;

  const resolved = resolveMediaUrl(imageUrl);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex flex-col items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[390px] bg-card rounded-card overflow-hidden border border-divider"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-divider">
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-tg-text truncate">
              {merchantName || "Original Receipt"}
            </h3>
            <p className="text-[12px] text-tg-hint">Original scanned photo</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt preview"
            className="w-8 h-8 rounded-full bg-neutral-tint inline-flex items-center justify-center text-tg-text"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 flex items-center justify-center bg-canvas min-h-[260px] max-h-[70vh] overflow-auto">
          {resolved ? (
            <img
              src={resolved}
              alt="Scanned receipt"
              className="w-full h-auto rounded-chip object-contain"
            />
          ) : (
            <div className="text-center py-10 px-4">
              <div className="w-12 h-12 rounded-full bg-primary-tint text-primary inline-flex items-center justify-center mx-auto mb-3">
                <ReceiptText className="w-6 h-6" />
              </div>
              <p className="text-[14px] font-semibold text-tg-text">Sample Demo Receipt</p>
              <p className="text-[13px] text-tg-hint mt-1">
                This bill was created with Zero-Cost Demo Mode. Upload any real receipt photo to
                inspect it here.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
