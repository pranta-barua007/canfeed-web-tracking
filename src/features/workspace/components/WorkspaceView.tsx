"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

const CanvasOverlay = dynamic(() => import("./CanvasOverlay"), {
    ssr: false,
});

import { type WorkspaceViewProps } from "../types";

function parseNavigationMessage(data: unknown): string | null {
    if (typeof data !== "object" || data === null) {
        return null;
    }
    const payload = data as Record<string, unknown>;
    if (payload.type !== "CANFEED_NAVIGATE" || typeof payload.url !== "string") {
        return null;
    }
    try {
        const parsed = new URL(payload.url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return null;
        }
        return parsed.href;
    } catch {
        return null;
    }
}

export function WorkspaceView({ targetUrl, width, height, scale, isCommentMode, onNavigate }: WorkspaceViewProps) {
    const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
    const isLoading = loadedUrl !== targetUrl;
    const iframeRef = useRef<HTMLIFrameElement>(null);

    useEffect(() => {
        if (!onNavigate) {
            return;
        }
        const handleMessage = (event: MessageEvent) => {
            if (event.origin !== window.location.origin) {
                return;
            }
            const contentWindow = iframeRef.current?.contentWindow;
            if (!contentWindow || event.source !== contentWindow) {
                return;
            }
            const nextUrl = parseNavigationMessage(event.data);
            if (nextUrl !== null) {
                onNavigate(nextUrl);
            }
        };
        window.addEventListener("message", handleMessage);
        return () => window.removeEventListener("message", handleMessage);
    }, [onNavigate]);

    return (
        <div
            className="bg-white shadow-2xl transition-all duration-300 relative border ring-1 ring-zinc-900/5 mb-8"
            style={{
                width: width,
                height: height,
                transform: `scale(${scale})`,
                transformOrigin: "top center",
                marginBottom: height * (scale - 1),
            }}
        >
            {isLoading && (
                <div className="absolute inset-0 flex items-center justify-center bg-zinc-50 z-20">
                    <div className="flex flex-col items-center gap-2 text-zinc-500">
                        <Loader2 className="h-8 w-8 animate-spin" />
                        <span className="text-sm font-medium">Loading preview...</span>
                    </div>
                </div>
            )}

            <iframe
                ref={iframeRef}
                id="proxy-iframe"
                key={targetUrl}
                src={`/api/proxy/v3?url=${encodeURIComponent(targetUrl)}&kind=document`}
                className="w-full h-full border-none"
                style={{ pointerEvents: isCommentMode ? "none" : "auto" }}
                loading="lazy"
                title={`Preview of ${targetUrl}`}
                // TODO(security): allow-same-origin is required by CanvasOverlay iframe.contentDocument inspection until DOM inspection migrates to a separate proxy origin over postMessage.
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                onLoad={() => setLoadedUrl(targetUrl)}
            />

            <div className={`absolute inset-0 z-10 pointer-events-none transition-opacity duration-300 ${isLoading ? 'opacity-0' : 'opacity-100'}`}>
                <CanvasOverlay
                    key={targetUrl}
                    width={width}
                    height={height}
                    url={targetUrl}
                    scale={scale}
                    iframeRef={iframeRef}
                />
            </div>
        </div>
    );
}
