"use client";
import type { CSSProperties, ReactNode } from "react";
import { useId } from "react";
import {
  AppWindow,
  ArrowRight,
  ArrowUp,
  BadgeCheck,
  Bell,
  ChevronDown,
  CircleCheck,
  Cpu,
  Eye,
  FolderPlus,
  Globe,
  HardDrive,
  LayoutDashboard,
  LoaderCircle,
  MemoryStick,
  MessageSquareText,
  Search,
  Sparkles,
  SquarePen,
  Stethoscope,
  X
} from "lucide-react";

import type { SceneOrganization, SceneProject } from "./SceneKit";
import { COLOR, MONO, ProfileAvatar, SceneFolder, SceneLogo, SwitcherPill } from "./SceneKit";
import { mix, SCENE_WIDTH } from "./sceneMath";

/** Console's full header only fits a window wider than the canvas, so these scenes lay out 1100px and scale down. */
export const WINDOW = { width: 1100, height: 618.75, header: 56, panel: 360 };

export const WINDOW_SCALE = SCENE_WIDTH / WINDOW.width;

export const ICON: CSSProperties = { display: "block", flexShrink: 0 };
const PRESSED_FOREGROUND = `color-mix(in oklab, ${COLOR.mutedForeground} 14%, ${COLOR.foreground})`;

export function SidekickWindow({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: WINDOW.width,
        height: WINDOW.height,
        overflow: "hidden",
        transform: `scale(${WINDOW_SCALE})`,
        transformOrigin: "0 0",
        background: COLOR.background
      }}
    >
      {children}
    </div>
  );
}

function SidekickSparkle({ size, turn = 0 }: { size: number; turn?: number }) {
  const gradientId = useId();
  return (
    <span style={{ display: "inline-flex", transform: `rotate(${12 * turn}deg) scale(${1 + 0.1 * turn})` }}>
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
        <defs>
          <linearGradient id={gradientId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#8b5cf6" />
            <stop offset="1" stopColor="#0ea5e9" />
          </linearGradient>
        </defs>
      </svg>
      <Sparkles size={size} strokeWidth={1.75} stroke={`url(#${gradientId})`} style={ICON} />
    </span>
  );
}

type ButtonKind = "primary" | "outline" | "ghost";

export function buttonStyle(kind: ButtonKind, extra?: CSSProperties): CSSProperties {
  const look: Record<ButtonKind, CSSProperties> = {
    primary: { background: COLOR.foreground, color: COLOR.background },
    outline: { border: `1px solid ${COLOR.border}`, background: COLOR.background, boxShadow: "0 1px 2px rgba(0,0,0,0.05)" },
    ghost: { color: COLOR.foreground }
  };
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 32,
    padding: "0 12px",
    borderRadius: 8,
    fontSize: 13,
    fontWeight: 500,
    ...look[kind],
    ...extra
  };
}

const NAV_LINKS = ["Projects", "Deployments", "Providers", "Templates"] as const;

type NavLink = (typeof NAV_LINKS)[number];

type TopNavProps = { organization: SceneOrganization; active: NavLink; launcherHighlight?: number; launcherPress?: number };

export function SidekickTopNav({ organization, active, launcherHighlight = 0, launcherPress = 0 }: TopNavProps) {
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: WINDOW.width,
        height: WINDOW.header,
        zIndex: 6,
        background: COLOR.background,
        borderBottom: `1px solid ${COLOR.border}`
      }}
    >
      <SceneLogo height={15} style={{ position: "absolute", left: 32, top: 20 }} />
      <div style={{ position: "absolute", left: 201, top: 0, height: WINDOW.header, display: "flex", alignItems: "center", gap: 4 }}>
        {NAV_LINKS.map(link => (
          <span
            key={link}
            style={{
              height: 34,
              display: "inline-flex",
              alignItems: "center",
              padding: "0 10px",
              borderRadius: 8,
              fontSize: 13.5,
              fontWeight: 500,
              color: link === active ? COLOR.foreground : COLOR.mutedForeground,
              background: link === active ? COLOR.muted : "transparent"
            }}
          >
            {link}
          </span>
        ))}
        <span
          style={{
            height: 34,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            padding: "0 10px",
            fontSize: 13.5,
            fontWeight: 500,
            color: COLOR.mutedForeground
          }}
        >
          Settings
          <ChevronDown size={14} strokeWidth={1.75} style={ICON} />
        </span>
      </div>
      <div style={{ position: "absolute", right: 32, top: 0, height: WINDOW.header, display: "flex", alignItems: "center", gap: 10 }}>
        <span
          style={{
            height: 36,
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            padding: "0 12px 0 11px",
            borderRadius: 10,
            border: `1px solid ${COLOR.border}`,
            color: COLOR.mutedForeground,
            fontFamily: MONO,
            fontSize: 12.5,
            fontWeight: 500
          }}
        >
          <Search size={16} strokeWidth={1.75} style={ICON} />
          ⌘K
        </span>
        <span
          data-scene-anchor="sidekick-launcher"
          style={{
            width: 36,
            height: 36,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 10,
            border: `1px solid ${COLOR.border}`,
            background: `linear-gradient(135deg, rgba(139,92,246,${0.1 + 0.1 * launcherHighlight}), rgba(14,165,233,${0.1 + 0.1 * launcherHighlight})), ${COLOR.background}`,
            boxShadow: launcherHighlight > 0 ? `0 0 0 ${3 * launcherHighlight}px color-mix(in oklab, #8b5cf6 18%, transparent)` : "none",
            transform: `scale(${1 - 0.06 * launcherPress})`
          }}
        >
          <SidekickSparkle size={16} turn={launcherHighlight} />
        </span>
        <span
          style={{
            width: 36,
            height: 36,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 10,
            color: COLOR.mutedForeground
          }}
        >
          <Bell size={16} strokeWidth={1.75} style={ICON} />
        </span>
        <SwitcherPill organization={organization} highlight={0} />
        <ProfileAvatar size={32} />
      </div>
    </div>
  );
}

export function DottedBackdrop() {
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: WINDOW.header,
        right: 0,
        bottom: 0,
        backgroundImage: `radial-gradient(circle, color-mix(in oklab, ${COLOR.foreground} 3.5%, transparent) 2px, transparent 2px)`,
        backgroundSize: "26px 26px"
      }}
    />
  );
}

/** Three columns of folders reflow to two as the panel docks. */
function folderSlot(index: number, dock: number) {
  const threeColumns = { x: 32 + (index % 3) * 352, y: 168 + Math.floor(index / 3) * 246, width: 332 };
  const twoColumns = { x: 32 + (index % 2) * 358, y: 168 + Math.floor(index / 2) * 246, width: 338 };
  return {
    x: mix(threeColumns.x, twoColumns.x, dock),
    y: mix(threeColumns.y, twoColumns.y, dock),
    width: mix(threeColumns.width, twoColumns.width, dock)
  };
}

type ProjectsPageProps = {
  organization: SceneOrganization;
  projects: SceneProject[];
  dock: number;
  launcherHighlight: number;
  launcherPress: number;
};

export function SidekickProjectsPage({ organization, projects, dock, launcherHighlight, launcherPress }: ProjectsPageProps) {
  const right = 32 + WINDOW.panel * dock;
  return (
    <>
      <DottedBackdrop />
      {projects.map((project, index) => (
        <SceneFolder key={project.name} {...folderSlot(index, dock)} project={project} />
      ))}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: WINDOW.header,
          height: 64,
          background: COLOR.background,
          borderBottom: `1px solid ${COLOR.border}`
        }}
      >
        <span
          style={{
            position: "absolute",
            left: 32,
            top: 0,
            height: 64,
            display: "flex",
            alignItems: "center",
            fontSize: 22,
            fontWeight: 700,
            letterSpacing: "-0.02em"
          }}
        >
          Projects
        </span>
        <div style={{ position: "absolute", right, top: 0, height: 64, display: "flex", alignItems: "center", gap: 10 }}>
          <span style={buttonStyle("outline", { height: 34 })}>
            <FolderPlus size={14} strokeWidth={1.75} style={ICON} />
            New project
          </span>
          <span style={buttonStyle("primary", { height: 36, padding: "0 18px", borderRadius: 10, fontWeight: 600 })}>
            New deployment
            <ArrowRight size={15} strokeWidth={1.75} style={ICON} />
          </span>
        </div>
      </div>
      <div style={{ position: "absolute", left: 32, right, top: 132, height: 24, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ fontFamily: MONO, fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", color: COLOR.mutedForeground }}>All projects</span>
        <span style={{ fontSize: 12, color: COLOR.mutedForeground }}>{projects.length} projects</span>
      </div>
      <SidekickTopNav organization={organization} active="Projects" launcherHighlight={launcherHighlight} launcherPress={launcherPress} />
    </>
  );
}

export type DeploymentStatus = "failed" | "updating" | "running";

const STATUS_BADGE: Record<DeploymentStatus, { label: string; reason?: string; foreground: string; background: string; dot: string }> = {
  failed: { label: "Deploy failed", reason: "web exited with code 1", foreground: "#B45309", background: "rgba(245,158,11,0.12)", dot: "#F59E0B" },
  updating: { label: "Updating", foreground: COLOR.mutedForeground, background: COLOR.muted, dot: COLOR.mutedForeground },
  running: { label: "Running", foreground: "#059669", background: "rgba(16,185,129,0.1)", dot: "#10B981" }
};

const WEB_SERVICE_STATE: Record<DeploymentStatus, { label: string; dot: string }> = {
  failed: { label: "0/1 ready", dot: "#F59E0B" },
  updating: { label: "Restarting", dot: COLOR.mutedForeground },
  running: { label: "1/1 ready", dot: "#10B981" }
};

const DETAIL_TABS = ["Details", "Template", "Logs", "Events", "Shell", "Update", "Settings"];

function SummaryValue({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
      <span style={{ fontFamily: MONO, fontSize: 10.5, letterSpacing: "0.06em", color: COLOR.mutedForeground }}>{label}</span>
      <span style={{ fontSize: 15, fontWeight: 600 }}>{children}</span>
    </div>
  );
}

function DeploymentSummaryCard() {
  return (
    <div
      style={{
        flexShrink: 0,
        width: 330,
        padding: 20,
        borderRadius: 12,
        border: `1px solid ${COLOR.border}`,
        background: COLOR.card,
        display: "flex",
        flexDirection: "column",
        gap: 18
      }}
    >
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <SummaryValue label="TOTAL SERVICES">2</SummaryValue>
        <SummaryValue label="COST/HR">$0.04</SummaryValue>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14 }}>
        <SummaryValue label="GPU">—</SummaryValue>
        <SummaryValue label="vCPU">1.5</SummaryValue>
        <SummaryValue label="MEMORY">1.5 GiB</SummaryValue>
        <SummaryValue label="STORAGE">3 GiB</SummaryValue>
      </div>
    </div>
  );
}

function VisitControl({ appear }: { appear: number }) {
  return (
    <span style={{ display: "flex", alignItems: "center", gap: 8, opacity: appear, transform: `translateY(${(1 - appear) * 4}px)` }}>
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          height: 36,
          padding: "0 12px",
          borderRadius: 6,
          border: `1px solid ${COLOR.border}`,
          fontSize: 13
        }}
      >
        <Globe size={15} strokeWidth={1.75} color={COLOR.mutedForeground} style={ICON} />
        storefront.acme.app
      </span>
      <span style={buttonStyle("primary", { height: 36, padding: "0 16px" })}>Visit</span>
    </span>
  );
}

function PlacementCard({ status }: { status: DeploymentStatus }) {
  const web = WEB_SERVICE_STATE[status];
  const services = [
    { name: "web", image: "ghcr.io/acme/storefront:2.4", state: web.label, dot: web.dot },
    { name: "db", image: "postgres:16", state: "1/1 ready", dot: "#10B981" }
  ];
  return (
    <div style={{ borderRadius: 12, border: `1px solid ${COLOR.border}`, background: COLOR.card, overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "12px 16px",
          borderBottom: `1px solid ${COLOR.border}`,
          fontSize: 13
        }}
      >
        <span style={{ fontWeight: 600 }}>provider.europlots.com</span>
        <span style={{ color: COLOR.mutedForeground }}>Netherlands</span>
      </div>
      <div style={{ padding: "10px 16px 4px", fontSize: 12, color: COLOR.mutedForeground }}>Services in this placement</div>
      {services.map(service => (
        <div key={service.name} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 16px", fontSize: 13 }}>
          <span style={{ width: 7, height: 7, borderRadius: 9999, background: service.dot, flexShrink: 0 }} />
          <span style={{ fontWeight: 600, width: 40 }}>{service.name}</span>
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", fontFamily: MONO, fontSize: 12, color: COLOR.mutedForeground }}>
            {service.image}
          </span>
          <span style={{ color: COLOR.mutedForeground, fontSize: 12.5 }}>{service.state}</span>
        </div>
      ))}
    </div>
  );
}

type DeploymentPageProps = {
  organization: SceneOrganization;
  status: DeploymentStatus;
  dock: number;
  diagnoseHighlight?: number;
  diagnosePress?: number;
  visitAppear?: number;
};

export function SidekickDeploymentPage({ organization, status, dock, diagnoseHighlight = 0, diagnosePress = 0, visitAppear = 0 }: DeploymentPageProps) {
  const badge = STATUS_BADGE[status];
  const isFailed = status === "failed";
  const right = 32 + WINDOW.panel * dock;
  const tabsTop = 300 + 48 * visitAppear;
  return (
    <>
      <DottedBackdrop />
      <div
        style={{
          position: "absolute",
          left: 32,
          right,
          top: WINDOW.header + 24,
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 24
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: COLOR.mutedForeground }}>
            <FolderPlus size={14} strokeWidth={1.75} style={ICON} />
            storefront
          </span>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                height: 24,
                padding: "0 10px",
                borderRadius: 9999,
                background: badge.background,
                color: badge.foreground,
                fontSize: 12.5,
                fontWeight: 500
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: 9999, background: badge.dot }} />
              {badge.label}
            </span>
            {badge.reason && <span style={{ fontSize: 13, color: COLOR.mutedForeground }}>{badge.reason}</span>}
          </span>
          <span style={{ fontSize: 30, fontWeight: 700, letterSpacing: "-0.025em", lineHeight: 1.1 }}>storefront-web</span>
          <span style={{ fontSize: 13, color: COLOR.mutedForeground }}>
            Deployed by <b style={{ color: COLOR.foreground, fontWeight: 600 }}>priya</b> · 2 hours ago
          </span>
          {visitAppear > 0.001 && <VisitControl appear={visitAppear} />}
          <span
            data-scene-anchor="sidekick-diagnose"
            style={buttonStyle(isFailed ? "primary" : "ghost", {
              alignSelf: "flex-start",
              background: isFailed ? (diagnoseHighlight > 0 ? PRESSED_FOREGROUND : COLOR.foreground) : undefined,
              transform: `scale(${1 - 0.05 * diagnosePress})`
            })}
          >
            <Sparkles size={15} strokeWidth={1.75} style={ICON} />
            {isFailed ? "Diagnose with Sidekick" : "Ask Sidekick"}
          </span>
        </div>
        <DeploymentSummaryCard />
      </div>
      <div
        style={{
          position: "absolute",
          left: 32,
          right,
          top: tabsTop,
          height: 42,
          display: "flex",
          alignItems: "flex-end",
          gap: 22,
          borderBottom: `1px solid ${COLOR.border}`
        }}
      >
        {DETAIL_TABS.map((tab, index) => (
          <span
            key={tab}
            style={{
              height: 40,
              display: "inline-flex",
              alignItems: "center",
              fontSize: 13.5,
              fontWeight: 500,
              color: index === 0 ? COLOR.foreground : COLOR.mutedForeground,
              borderBottom: `2px solid ${index === 0 ? COLOR.foreground : "transparent"}`,
              marginBottom: -1
            }}
          >
            {tab}
          </span>
        ))}
      </div>
      <div style={{ position: "absolute", left: 32, right, top: tabsTop + 64, display: "flex", flexDirection: "column", gap: 10 }}>
        <span style={{ fontFamily: MONO, fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", color: COLOR.mutedForeground }}>Placements</span>
        <PlacementCard status={status} />
      </div>
      <SidekickTopNav organization={organization} active="Deployments" />
    </>
  );
}

type PanelProps = { openness: number; contextLabel?: string; hasNewChat: boolean; isScrolledToEnd: boolean; children: ReactNode };

export function SidekickPanel({ openness, contextLabel, hasNewChat, isScrolledToEnd, children }: PanelProps) {
  return (
    <div
      style={{
        position: "absolute",
        right: 0,
        top: WINDOW.header,
        bottom: 0,
        width: WINDOW.panel,
        zIndex: 5,
        display: "flex",
        flexDirection: "column",
        background: COLOR.background,
        borderLeft: `1px solid ${COLOR.border}`,
        opacity: openness,
        transform: `translateX(${(1 - openness) * 34}px)`,
        visibility: openness > 0.001 ? "visible" : "hidden"
      }}
    >
      <div
        style={{
          height: 60,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 16px",
          borderBottom: `1px solid ${COLOR.border}`
        }}
      >
        <span style={{ fontSize: 16, fontWeight: 600 }}>Sidekick</span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 10, color: COLOR.mutedForeground }}>
          <span
            style={{
              height: 22,
              display: "inline-flex",
              alignItems: "center",
              padding: "0 9px",
              borderRadius: 6,
              border: `1px solid ${COLOR.border}`,
              fontSize: 12
            }}
          >
            Beta
          </span>
          {hasNewChat && <SquarePen size={16} strokeWidth={1.75} style={ICON} />}
          <X size={16} strokeWidth={1.75} style={ICON} />
        </span>
      </div>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: "hidden",
          padding: 16,
          display: "flex",
          flexDirection: "column",
          justifyContent: isScrolledToEnd ? "flex-end" : "flex-start",
          gap: 14
        }}
      >
        {children}
      </div>
      <SidekickComposer contextLabel={contextLabel} />
    </div>
  );
}

function SidekickComposer({ contextLabel }: { contextLabel?: string }) {
  return (
    <div style={{ flexShrink: 0, padding: 12, borderTop: `1px solid ${COLOR.border}`, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: 8, borderRadius: 12, border: `1px solid ${COLOR.border}` }}>
        {contextLabel && (
          <span
            style={{
              alignSelf: "flex-start",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              margin: "2px 0 0 4px",
              padding: "4px 8px",
              borderRadius: 6,
              background: COLOR.muted,
              fontSize: 12,
              fontWeight: 500
            }}
          >
            <LayoutDashboard size={13} strokeWidth={1.75} style={ICON} />
            {contextLabel}
          </span>
        )}
        <span style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
          <span style={{ flex: 1, minHeight: 40, padding: "6px 8px", fontSize: 14, color: COLOR.mutedForeground }}>Ask anything about your deployments...</span>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              background: COLOR.foreground,
              color: COLOR.background,
              opacity: 0.5
            }}
          >
            <ArrowUp size={16} strokeWidth={1.75} style={ICON} />
          </span>
        </span>
      </div>
      <span style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "0 4px", fontSize: 11.5, color: COLOR.mutedForeground }}>
        <span>AI can make mistakes; always verify.</span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          Send feedback
          <MessageSquareText size={13} strokeWidth={1.75} style={ICON} />
        </span>
      </span>
    </div>
  );
}

const GENERAL_EXAMPLE_PROMPTS = ["Deploy a web app", "Run an LLM on a GPU", "What will my balance cover?", "Why did my deployment close?"];

export function SidekickExamplePrompts({ hoveredIndex, press }: { hoveredIndex: number; press: number }) {
  return (
    <div style={{ margin: "auto 0", display: "flex", flexDirection: "column", alignItems: "center", gap: 20, padding: "32px 0" }}>
      <span style={{ fontSize: 20, fontWeight: 600 }}>What do you want to do?</span>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
        {GENERAL_EXAMPLE_PROMPTS.map((prompt, index) => (
          <span
            key={prompt}
            data-scene-anchor={`sidekick-prompt-${index}`}
            style={{
              height: 32,
              display: "inline-flex",
              alignItems: "center",
              padding: "0 13px",
              borderRadius: 9999,
              border: `1px solid ${COLOR.border}`,
              fontSize: 13,
              fontWeight: 500,
              background: index === hoveredIndex ? COLOR.muted : COLOR.background,
              boxShadow: "0 1px 2px rgba(0,0,0,0.05)",
              transform: index === hoveredIndex ? `scale(${1 - 0.04 * press})` : "none"
            }}
          >
            {prompt}
          </span>
        ))}
      </div>
    </div>
  );
}

export function SidekickQuestion({ appear = 1, children }: { appear?: number; children: ReactNode }) {
  return (
    <div
      style={{
        alignSelf: "flex-end",
        maxWidth: "85%",
        padding: "8px 12px",
        borderRadius: 16,
        background: COLOR.muted,
        fontSize: 13.5,
        lineHeight: "20px",
        opacity: appear,
        transform: `translateY(${(1 - appear) * 6}px)`,
        flexShrink: 0
      }}
    >
      {children}
    </div>
  );
}

export function SidekickReads({ reads }: { reads: { label: string; appear: number }[] }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, flexShrink: 0 }}>
      {reads
        .filter(read => read.appear > 0.001)
        .map(read => (
          <span
            key={read.label}
            style={{
              height: 24,
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "0 9px",
              borderRadius: 9999,
              border: `1px solid ${COLOR.border}`,
              fontSize: 12,
              color: COLOR.mutedForeground,
              opacity: Math.min(1, read.appear),
              transform: `scale(${0.92 + 0.08 * read.appear})`
            }}
          >
            <Eye size={12} strokeWidth={1.75} style={ICON} />
            {read.label}
          </span>
        ))}
    </div>
  );
}

export function SidekickAnswer({ children }: { children: ReactNode }) {
  return <div style={{ fontSize: 13.5, lineHeight: "21px", flexShrink: 0 }}>{children}</div>;
}

function cardStyle(appear: number, extra?: CSSProperties): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    padding: 16,
    borderRadius: 12,
    border: `1px solid ${COLOR.border}`,
    background: COLOR.card,
    flexShrink: 0,
    opacity: appear,
    transform: `translateY(${(1 - appear) * 8}px)`,
    ...extra
  };
}

export function SidekickDiagnosis({ appear = 1 }: { appear?: number }) {
  return (
    <div style={cardStyle(appear)}>
      <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13.5, fontWeight: 600 }}>
        <Stethoscope size={15} strokeWidth={1.75} color={COLOR.mutedForeground} style={ICON} />
        What went wrong
      </span>
      <span
        style={{
          padding: "8px 12px",
          borderRadius: 6,
          border: `1px solid ${COLOR.border}`,
          background: COLOR.muted,
          fontFamily: MONO,
          fontSize: 11.5,
          lineHeight: "17px",
          color: "#B91C1C",
          whiteSpace: "pre"
        }}
      >
        {"[web] Error: missing DATABASE_URL\n[web] exited with code 1"}
      </span>
      <div style={{ fontSize: 13.5, lineHeight: "20px" }}>web stops at startup because DATABASE_URL isn&apos;t set, so it never connects to db.</div>
    </div>
  );
}

const TEMPLATE_RESOURCES = [
  { Icon: Cpu, value: "0.5" },
  { Icon: MemoryStick, value: "512 MiB" },
  { Icon: HardDrive, value: "512 MiB" }
];

export function SidekickTemplateCard({ appear, deployHighlight }: { appear: number; deployHighlight: number }) {
  return (
    <div style={cardStyle(appear)}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 500, color: "#2563EB" }}>
        <BadgeCheck size={14} strokeWidth={1.75} style={ICON} />
        Official template
      </span>
      <span style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
        <span
          style={{
            width: 36,
            height: 36,
            borderRadius: 8,
            border: `1px solid ${COLOR.border}`,
            background: COLOR.muted,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0
          }}
        >
          <AppWindow size={16} strokeWidth={1.75} style={ICON} />
        </span>
        <span style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>Hello World</span>
          <span style={{ fontSize: 12.5, color: COLOR.mutedForeground }}>Akash Network · Console</span>
        </span>
      </span>
      <div style={{ fontSize: 13, lineHeight: "19px", color: COLOR.mutedForeground }}>Console&apos;s own hello world web page.</div>
      <span style={{ display: "flex", alignItems: "center", gap: 16, paddingTop: 12, borderTop: `1px solid ${COLOR.border}`, fontSize: 13 }}>
        {TEMPLATE_RESOURCES.map(({ Icon, value }, index) => (
          <span key={index} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Icon size={15} strokeWidth={1.75} style={{ ...ICON, opacity: 0.5 }} />
            {value}
          </span>
        ))}
      </span>
      <span style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <span style={buttonStyle("ghost")}>View template</span>
        <span data-scene-anchor="sidekick-deploy" style={buttonStyle("primary", { background: deployHighlight > 0 ? PRESSED_FOREGROUND : COLOR.foreground })}>
          Deploy
          <ArrowRight size={14} strokeWidth={1.75} style={ICON} />
        </span>
      </span>
    </div>
  );
}

export type UpdateCardState = "asking" | "applying" | "sent";

type UpdateCardProps = { state: UpdateCardState; applyHighlight: number; applyPress: number; spinnerTurn: number };

export function SidekickUpdateCard({ state, applyHighlight, applyPress, spinnerTurn }: UpdateCardProps) {
  return (
    <div style={cardStyle(1, { border: `1px solid color-mix(in oklab, ${COLOR.foreground} 60%, transparent)` })}>
      <span style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
        <span style={{ fontSize: 14, fontWeight: 600 }}>Update storefront-web</span>
        <span style={{ fontFamily: MONO, fontSize: 12, color: COLOR.mutedForeground }}>service: web</span>
      </span>
      <span style={{ borderRadius: 6, border: `1px solid ${COLOR.border}`, background: COLOR.muted, overflow: "hidden", fontFamily: MONO, fontSize: 12 }}>
        <span style={{ display: "block", padding: "6px 12px", background: "rgba(16,185,129,0.1)", color: "#047857" }}>+ DATABASE_URL=postgres://db/store</span>
      </span>
      <span style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13.5 }}>
        <UpdateCardRow label="Resources, provider, lease" value="unchanged" />
        <UpdateCardRow label="Downtime" value="container restarts once" />
      </span>
      {state === "sent" ? (
        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 13.5, lineHeight: "20px", color: COLOR.mutedForeground }}>
          <CircleCheck size={16} strokeWidth={1.75} color="#16A34A" style={{ ...ICON, marginTop: 2 }} />
          Update sent. Follow the rollout in Activities.
        </div>
      ) : (
        <span style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <span style={buttonStyle("outline", { opacity: state === "applying" ? 0.5 : 1 })}>Cancel</span>
          <span
            data-scene-anchor="sidekick-apply"
            style={buttonStyle("primary", {
              background: applyHighlight > 0 ? PRESSED_FOREGROUND : COLOR.foreground,
              transform: `scale(${1 - 0.05 * applyPress})`
            })}
          >
            {state === "applying" && <LoaderCircle size={14} strokeWidth={1.75} style={{ ...ICON, transform: `rotate(${(spinnerTurn * 360) % 360}deg)` }} />}
            Apply update
          </span>
        </span>
      )}
    </div>
  );
}

function UpdateCardRow({ label, value }: { label: string; value: string }) {
  return (
    <span style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
      <span style={{ color: COLOR.mutedForeground }}>{label}</span>
      <span style={{ fontWeight: 500 }}>{value}</span>
    </span>
  );
}
