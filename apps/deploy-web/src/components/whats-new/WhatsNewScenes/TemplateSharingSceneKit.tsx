"use client";
import type { CSSProperties, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowRight,
  BadgeCheck,
  Bookmark,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Database,
  Download,
  Flame,
  Folder,
  Gamepad2,
  GitFork,
  Globe,
  HardDrive,
  History,
  LayoutGrid,
  LoaderCircle,
  Lock,
  MemoryStick,
  Microchip,
  PenLine,
  Rocket,
  RotateCcw,
  Search,
  Share2,
  ShieldAlert,
  Sparkles,
  Star,
  TrendingUp,
  Upload,
  Users,
  Wrench
} from "lucide-react";

import type { SceneOrganization } from "./SceneKit";
import { COLOR, MONO, OrganizationBadge } from "./SceneKit";
import { clamp, mix } from "./sceneMath";
import { buttonStyle, DottedBackdrop, ICON, SidekickTopNav, WINDOW } from "./SidekickSceneKit";

const AMBER = "var(--scene-amber)";
const BLUE = "var(--scene-blue)";
const GREEN = "var(--scene-green)";
const ORANGE = "var(--scene-orange)";

const OVERLINE: CSSProperties = { fontFamily: MONO, fontSize: 10.5, letterSpacing: "0.08em", textTransform: "uppercase", color: COLOR.mutedForeground };

export type SceneTemplate = {
  title: string;
  summary: string;
  icon: LucideIcon;
  publisher: SceneOrganization & { isVerified?: boolean };
  isOfficial?: boolean;
  isTrending?: boolean;
  stillUp?: string;
  resources: { gpu?: string; cpu: string; memory: string; storage: string };
  deploys: number;
  forks?: number;
  versions?: number;
};

export type GallerySource = "all" | "official" | "community";

export type GallerySort = "popular" | "trending" | "newest";

const SOURCE_SEGMENTS: { id: GallerySource; label: string; icon?: LucideIcon; count: number }[] = [
  { id: "all", label: "All", count: 47 },
  { id: "official", label: "Official", icon: BadgeCheck, count: 35 },
  { id: "community", label: "Community", icon: Users, count: 12 }
];

const SORT_SEGMENTS: { id: GallerySort; label: string; icon: LucideIcon }[] = [
  { id: "popular", label: "Popular", icon: Flame },
  { id: "trending", label: "Trending", icon: TrendingUp },
  { id: "newest", label: "Newest", icon: Clock }
];

const USE_CASES: { label: string; icon: LucideIcon; count: number }[] = [
  { label: "All", icon: LayoutGrid, count: 47 },
  { label: "AI - GPU", icon: Sparkles, count: 9 },
  { label: "AI - CPU", icon: Cpu, count: 6 },
  { label: "Databases", icon: Database, count: 8 },
  { label: "Games", icon: Gamepad2, count: 4 },
  { label: "Tools", icon: Wrench, count: 12 },
  { label: "Web", icon: Globe, count: 8 }
];

const GALLERY = {
  sidebar: 196,
  contentLeft: 220,
  contentRight: WINDOW.width - 24,
  controlsTop: 134,
  overlineTop: 186,
  cardsTop: 210,
  cardHeight: 194,
  gap: 16
};

const CARD_WIDTH = (GALLERY.contentRight - GALLERY.contentLeft - 2 * GALLERY.gap) / 3;

export function galleryCardSlot(index: number) {
  return {
    x: GALLERY.contentLeft + (index % 3) * (CARD_WIDTH + GALLERY.gap),
    y: GALLERY.cardsTop + Math.floor(index / 3) * (GALLERY.cardHeight + GALLERY.gap),
    width: CARD_WIDTH
  };
}

function Segments<Id extends string>({
  label,
  segments,
  selected,
  hovered,
  press,
  anchorPrefix
}: {
  label?: string;
  segments: { id: Id; label: string; icon?: LucideIcon; count?: number }[];
  selected: Id;
  hovered?: Id;
  press?: number;
  anchorPrefix: string;
}) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
      {label && <span style={{ fontSize: 13, color: COLOR.mutedForeground }}>{label}</span>}
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 2,
          padding: 2,
          borderRadius: 10,
          border: `1px solid ${COLOR.border}`,
          background: `color-mix(in oklab, ${COLOR.muted} 60%, transparent)`
        }}
      >
        {segments.map(segment => {
          const isSelected = segment.id === selected;
          const isHovered = segment.id === hovered;
          const Icon = segment.icon;
          return (
            <span
              key={segment.id}
              data-scene-anchor={`${anchorPrefix}-${segment.id}`}
              style={{
                height: 32,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "0 10px",
                borderRadius: 8,
                fontSize: 13,
                fontWeight: 500,
                whiteSpace: "nowrap",
                color: isSelected || isHovered ? COLOR.foreground : COLOR.mutedForeground,
                background: isSelected ? COLOR.background : "transparent",
                boxShadow: isSelected ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                transform: `scale(${isHovered ? 1 - 0.05 * (press ?? 0) : 1})`
              }}
            >
              {Icon && <Icon size={14} strokeWidth={1.75} style={ICON} />}
              {segment.label}
              {segment.count !== undefined && <span style={{ fontFamily: MONO, fontSize: 11, color: COLOR.mutedForeground }}>{segment.count}</span>}
            </span>
          );
        })}
      </span>
    </span>
  );
}

function UseCaseNav() {
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: WINDOW.header + 60,
        bottom: 0,
        width: GALLERY.sidebar,
        padding: "20px 16px",
        background: COLOR.background,
        borderRight: `1px solid ${COLOR.border}`,
        display: "flex",
        flexDirection: "column",
        gap: 2
      }}
    >
      <span style={{ ...OVERLINE, padding: "0 8px 10px" }}>Filter by use case</span>
      {USE_CASES.map(({ label, icon: Icon, count }, index) => (
        <span
          key={label}
          style={{
            height: 32,
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "0 8px",
            borderRadius: 8,
            fontSize: 13,
            fontWeight: index === 0 ? 600 : 500,
            color: index === 0 ? COLOR.foreground : COLOR.mutedForeground,
            background: index === 0 ? COLOR.muted : "transparent"
          }}
        >
          <Icon size={15} strokeWidth={1.75} style={ICON} />
          <span style={{ flex: 1 }}>{label}</span>
          <span style={{ fontFamily: MONO, fontSize: 11, color: COLOR.mutedForeground }}>{count}</span>
        </span>
      ))}
    </div>
  );
}

function PageTitleBar({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: WINDOW.header,
        height: 60,
        padding: "0 24px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        background: COLOR.background,
        borderBottom: `1px solid ${COLOR.border}`
      }}
    >
      <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: "-0.02em" }}>{title}</span>
      {children}
    </div>
  );
}

type GalleryPageProps = {
  organization: SceneOrganization;
  source: GallerySource;
  sort: GallerySort;
  hoveredSource?: GallerySource;
  hoveredSort?: GallerySort;
  press: number;
  children: ReactNode;
};

export function TemplateGalleryPage({ organization, source, sort, hoveredSource, hoveredSort, press, children }: GalleryPageProps) {
  const sourceLabel = SOURCE_SEGMENTS.find(segment => segment.id === source)?.label;
  const sortLabel = SORT_SEGMENTS.find(segment => segment.id === sort)?.label;
  return (
    <>
      <DottedBackdrop />
      <PageTitleBar title="Templates">
        <span style={buttonStyle("outline", { height: 32 })}>My templates</span>
      </PageTitleBar>
      <UseCaseNav />
      <div
        style={{
          position: "absolute",
          left: GALLERY.contentLeft,
          right: WINDOW.width - GALLERY.contentRight,
          top: GALLERY.controlsTop,
          height: 38,
          display: "flex",
          alignItems: "center",
          gap: 10
        }}
      >
        <Segments segments={SOURCE_SEGMENTS} selected={source} hovered={hoveredSource} press={press} anchorPrefix="gallery-source" />
        <span
          style={{
            width: 250,
            height: 36,
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            padding: "0 12px",
            borderRadius: 8,
            border: `1px solid ${COLOR.border}`,
            background: COLOR.background,
            fontSize: 13,
            color: COLOR.mutedForeground
          }}
        >
          <Search size={15} strokeWidth={1.75} style={ICON} />
          Search templates or publishers
        </span>
        <span style={{ marginLeft: "auto" }}>
          <Segments label="Sort" segments={SORT_SEGMENTS} selected={sort} hovered={hoveredSort} press={press} anchorPrefix="gallery-sort" />
        </span>
      </div>
      <div
        style={{
          position: "absolute",
          left: GALLERY.contentLeft,
          right: WINDOW.width - GALLERY.contentRight,
          top: GALLERY.overlineTop,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center"
        }}
      >
        <span style={OVERLINE}>{`${sourceLabel} templates · ${sortLabel}`}</span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: COLOR.mutedForeground }}>
          <ShieldAlert size={13} strokeWidth={1.75} style={ICON} />
          Community templates are shared by Akash users and are not reviewed by Akash.
        </span>
      </div>
      {children}
      <SidekickTopNav organization={organization} active="Templates" />
    </>
  );
}

function HardwareProfile({ resources }: { resources: SceneTemplate["resources"] }) {
  const items: [LucideIcon, string][] = resources.gpu
    ? [
        [Microchip, resources.gpu],
        [MemoryStick, resources.memory]
      ]
    : [
        [Cpu, resources.cpu],
        [MemoryStick, resources.memory],
        [HardDrive, resources.storage]
      ];
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, fontFamily: MONO, fontSize: 11, color: COLOR.mutedForeground }}>
      {items.map(([Icon, value]) => (
        <span key={value} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
          <Icon size={13} strokeWidth={1.75} style={{ ...ICON, opacity: 0.7 }} />
          {value}
        </span>
      ))}
    </span>
  );
}

function UsageStats({ template }: { template: SceneTemplate }) {
  const stats: [string, LucideIcon, number | undefined][] = [
    ["versions", History, template.versions],
    ["forks", GitFork, template.forks],
    ["deploys", Rocket, template.deploys]
  ];
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, marginLeft: "auto" }}>
      {stats
        .filter(([, , value]) => !!value)
        .map(([label, Icon, value]) => (
          <span key={label} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontFamily: MONO, fontSize: 11.5, color: COLOR.mutedForeground }}>
            <Icon size={14} strokeWidth={1.75} style={{ ...ICON, opacity: 0.6 }} />
            {value}
          </span>
        ))}
    </span>
  );
}

function TrendingBadge() {
  return (
    <span
      style={{
        flexShrink: 0,
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        padding: "1px 8px",
        borderRadius: 9999,
        border: "1px solid rgba(234,88,12,0.25)",
        background: "rgba(234,88,12,0.1)",
        color: ORANGE,
        fontFamily: MONO,
        fontSize: 11,
        fontWeight: 500
      }}
    >
      <span style={{ width: 6, height: 6, borderRadius: 9999, background: "currentColor" }} />
      Trending
    </span>
  );
}

type GalleryCardProps = { template: SceneTemplate; x: number; y: number; width: number; appear?: number; hover?: number; anchor?: string };

export function SceneGalleryCard({ template, x, y, width, appear = 1, hover = 0, anchor }: GalleryCardProps) {
  const Icon = template.icon;
  const isCommunity = !template.isOfficial;
  return (
    <div
      data-scene-anchor={anchor}
      style={{
        position: "absolute",
        left: x,
        top: y,
        width,
        height: GALLERY.cardHeight,
        display: "flex",
        flexDirection: "column",
        padding: "16px 16px 14px",
        borderRadius: 14,
        background: COLOR.card,
        border: `1px solid color-mix(in oklab, ${BLUE} ${Math.round(45 * hover)}%, ${COLOR.border})`,
        boxShadow: `0 1px 2px rgba(0,0,0,0.05), 0 4px 12px -6px rgba(0,0,0,${0.12 * hover}), 0 0 0 1px rgba(37,99,235,${0.18 * hover})`,
        opacity: clamp(appear),
        transform: `translateY(${(1 - clamp(appear)) * 8 - 2 * hover}px)`,
        visibility: appear > 0.001 ? "visible" : "hidden"
      }}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span
          style={{
            width: 32,
            height: 32,
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 8,
            border: `1px solid ${COLOR.border}`,
            background: COLOR.muted
          }}
        >
          <Icon size={16} strokeWidth={1.75} style={ICON} />
        </span>
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: 15.5,
            fontWeight: 700,
            letterSpacing: "-0.01em"
          }}
        >
          {template.title}
        </span>
        {template.isTrending && <TrendingBadge />}
      </span>
      <span
        style={{
          marginTop: 10,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          fontSize: 12.5,
          lineHeight: "17px",
          color: COLOR.mutedForeground
        }}
      >
        {template.summary}
      </span>
      <span
        style={{
          marginTop: 10,
          minHeight: 36,
          display: "flex",
          flexWrap: "wrap",
          alignContent: "flex-start",
          alignItems: "center",
          columnGap: 6,
          fontSize: 12,
          lineHeight: "18px",
          color: COLOR.mutedForeground,
          whiteSpace: "nowrap"
        }}
      >
        <OrganizationBadge organization={template.publisher} size={18} />
        <span style={{ color: COLOR.foreground, fontWeight: 500 }}>{template.publisher.name}</span>
        {template.publisher.isVerified && <BadgeCheck size={14} strokeWidth={1.75} color={BLUE} style={ICON} />}
        {template.isOfficial && <span>· awesome-akash</span>}
        {template.stillUp && <span>· {template.stillUp}</span>}
      </span>
      {isCommunity && (
        <span style={{ marginTop: 8, display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 500, color: AMBER }}>
          <ShieldAlert size={14} strokeWidth={1.75} style={ICON} />
          Community · not reviewed by Akash
        </span>
      )}
      <span style={{ flex: 1 }} />
      <span style={{ margin: "0 -16px", height: 1, background: COLOR.border }} />
      <span style={{ marginTop: 12, display: "flex", alignItems: "center" }}>
        <HardwareProfile resources={template.resources} />
        <UsageStats template={template} />
      </span>
    </div>
  );
}

const SDL_LINES = [
  'version: "2.0"',
  "services:",
  "  web:",
  "    image: ghcr.io/acme/storefront:2.4",
  "    env:",
  "      - DATABASE_URL",
  "    expose:",
  "      - port: 3000",
  "        as: 80",
  "        to:",
  "          - global: true",
  "  db:",
  "    image: postgres:16",
  "profiles:",
  "  compute:",
  "    web:",
  "      resources:",
  "        cpu:",
  "          units: 1"
];

function FieldBox({ label, value, width, isMono }: { label: string; value: string; width: number | string; isMono?: boolean }) {
  return (
    <span style={{ width, display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ ...OVERLINE, fontSize: 10 }}>{label}</span>
      <span
        style={{
          height: 34,
          display: "flex",
          alignItems: "center",
          padding: "0 11px",
          borderRadius: 8,
          border: `1px solid ${COLOR.border}`,
          background: COLOR.background,
          fontSize: 13,
          fontFamily: isMono ? MONO : undefined
        }}
      >
        {value}
      </span>
    </span>
  );
}

function ServiceCard({ name, image, isOpen }: { name: string; image: string; isOpen: boolean }) {
  return (
    <div
      style={{
        borderRadius: 12,
        border: `1px solid ${COLOR.border}`,
        background: COLOR.muted,
        padding: "10px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 10
      }}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 8, fontFamily: MONO, fontSize: 12.5, fontWeight: 600 }}>
        {name.toUpperCase()}
        <span style={{ flex: 1 }} />
        <ChevronDown size={15} strokeWidth={1.75} style={{ ...ICON, transform: isOpen ? "rotate(180deg)" : "none" }} />
      </span>
      {isOpen && (
        <span
          style={{
            borderRadius: 10,
            border: `1px solid ${COLOR.border}`,
            background: COLOR.background,
            padding: 12,
            display: "flex",
            flexDirection: "column",
            gap: 8
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 600 }}>Docker image</span>
          <span
            style={{ height: 34, display: "flex", alignItems: "center", padding: "0 11px", borderRadius: 8, border: `1px solid ${COLOR.border}`, fontSize: 13 }}
          >
            {image}
          </span>
        </span>
      )}
    </div>
  );
}

type ConfigurePageProps = { organization: SceneOrganization; saveHighlight: number; savePress: number };

export function ConfigureTemplatePage({ organization, saveHighlight, savePress }: ConfigurePageProps) {
  const bodyTop = WINDOW.header + 118;
  const splitAt = 560;
  return (
    <>
      <div style={{ position: "absolute", left: 24, top: WINDOW.header + 22, display: "flex", flexDirection: "column", gap: 8 }}>
        <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em" }}>Configure your template</span>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              height: 24,
              padding: "0 10px",
              borderRadius: 9999,
              border: `1px solid color-mix(in oklab, ${BLUE} 40%, transparent)`,
              color: BLUE,
              fontSize: 12,
              fontWeight: 500
            }}
          >
            <Bookmark size={12} strokeWidth={1.75} style={ICON} />
            Template mode
          </span>
        </span>
        <span style={{ fontSize: 13, color: COLOR.mutedForeground }}>
          Turn on <span style={{ color: COLOR.foreground, fontWeight: 600 }}>Ask the deployer</span> for values each person should fill in.
        </span>
      </div>
      <div style={{ position: "absolute", right: 24, top: WINDOW.header + 24, display: "flex", alignItems: "center", gap: 28 }}>
        <span style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={OVERLINE}>Your template</span>
          <span style={{ fontFamily: MONO, fontSize: 14, fontWeight: 600 }}>2 services · 1.5 vCPU</span>
        </span>
        <span style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={OVERLINE}>Asked to the deployer</span>
          <span style={{ fontFamily: MONO, fontSize: 14, fontWeight: 600 }}>1 value</span>
        </span>
        <span
          data-scene-anchor="save-template"
          style={buttonStyle("primary", {
            height: 38,
            padding: "0 16px",
            borderRadius: 8,
            background: `color-mix(in oklab, ${COLOR.mutedForeground} ${Math.round(saveHighlight * 14)}%, ${COLOR.foreground})`,
            boxShadow: saveHighlight > 0 ? `0 0 0 ${3 * saveHighlight}px color-mix(in oklab, ${COLOR.foreground} 14%, transparent)` : "none",
            transform: `scale(${1 - 0.05 * savePress})`
          })}
        >
          <Bookmark size={14} strokeWidth={1.75} style={ICON} />
          Save template
        </span>
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          top: bodyTop,
          width: splitAt,
          bottom: 0,
          borderTop: `1px solid ${COLOR.border}`,
          borderRight: `1px solid ${COLOR.border}`
        }}
      >
        <div style={{ height: 46, padding: "0 16px", display: "flex", alignItems: "center", gap: 10, borderBottom: `1px solid ${COLOR.border}` }}>
          <span style={{ ...OVERLINE, flex: 1 }}>Template</span>
          <span style={buttonStyle("outline", { height: 30 })}>
            <Upload size={14} strokeWidth={1.75} style={ICON} />
            Import SDL
          </span>
          <Download size={15} strokeWidth={1.75} style={ICON} />
          <RotateCcw size={15} strokeWidth={1.75} style={ICON} />
        </div>
        <div style={{ padding: "16px 36px", display: "flex", flexDirection: "column", gap: 16 }}>
          <span style={{ display: "flex", gap: 14 }}>
            <FieldBox label="Name" value="storefront" width="50%" />
            <FieldBox label="Region" value="Any region" width="50%" />
          </span>
          <ServiceCard name="web" image="ghcr.io/acme/storefront:2.4" isOpen />
          <ServiceCard name="db" image="postgres:16" isOpen={false} />
        </div>
      </div>
      <div style={{ position: "absolute", left: splitAt, right: 0, top: bodyTop, bottom: 0, borderTop: `1px solid ${COLOR.border}` }}>
        <div style={{ height: 46, padding: "0 16px", display: "flex", alignItems: "center", borderBottom: `1px solid ${COLOR.border}` }}>
          <span style={OVERLINE}>SDL preview</span>
        </div>
        <div style={{ padding: "10px 16px", display: "flex", flexDirection: "column", fontFamily: MONO, fontSize: 12.5, lineHeight: "19px" }}>
          {SDL_LINES.map((line, index) => (
            <span key={index} style={{ display: "flex", gap: 16, whiteSpace: "pre" }}>
              <span style={{ width: 18, textAlign: "right", color: COLOR.mutedForeground }}>{index + 1}</span>
              {line}
            </span>
          ))}
        </div>
      </div>
      <SidekickTopNav organization={organization} active="Deployments" />
    </>
  );
}

export type SceneVisibility = "private" | "public";

const VISIBILITY_PILL: Record<SceneVisibility, { icon: LucideIcon; label: string }> = {
  private: { icon: Lock, label: "Private" },
  public: { icon: Globe, label: "Public" }
};

function Pill({ children, isMono, pop = 0 }: { children: ReactNode; isMono?: boolean; pop?: number }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        height: 24,
        padding: "0 9px",
        borderRadius: 8,
        border: `1px solid ${COLOR.border}`,
        fontFamily: isMono ? MONO : undefined,
        fontSize: 12,
        fontWeight: 500,
        transform: `scale(${1 + 0.12 * pop})`
      }}
    >
      {children}
    </span>
  );
}

function PublisherCard({ organization }: { organization: SceneOrganization }) {
  const rows: [string, string][] = [
    ["Saved", "Dec 21, 2026"],
    ["Current version", "v1"]
  ];
  return (
    <div
      style={{
        position: "absolute",
        right: 32,
        top: WINDOW.header + 210,
        width: 270,
        padding: 18,
        borderRadius: 14,
        border: `1px solid ${COLOR.border}`,
        background: COLOR.card,
        display: "flex",
        flexDirection: "column",
        gap: 8
      }}
    >
      <span style={OVERLINE}>Publisher</span>
      <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, fontWeight: 600 }}>
        <OrganizationBadge organization={organization} size={22} />
        {organization.name}
      </span>
      <span style={{ fontSize: 12.5, color: COLOR.mutedForeground }}>4 templates · 120 deploys</span>
      <span style={buttonStyle("outline", { marginTop: 4 })}>View publisher</span>
      <span style={{ height: 1, background: COLOR.border, margin: "6px -18px" }} />
      {rows.map(([label, value]) => (
        <span key={label} style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
          <span style={{ color: COLOR.mutedForeground }}>{label}</span>
          <span style={{ fontWeight: 600 }}>{value}</span>
        </span>
      ))}
    </div>
  );
}

type TemplatePageProps = {
  organization: SceneOrganization;
  title: string;
  summary: string;
  visibility: SceneVisibility;
  visibilityPop?: number;
  shareHighlight?: number;
  sharePress?: number;
};

export function TemplateDetailPage({ organization, title, summary, visibility, visibilityPop = 0, shareHighlight = 0, sharePress = 0 }: TemplatePageProps) {
  const pill = VISIBILITY_PILL[visibility];
  const PillIcon = pill.icon;
  return (
    <>
      <DottedBackdrop />
      <div style={{ position: "absolute", left: 32, top: WINDOW.header + 24, display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
        <span style={{ fontWeight: 500 }}>Templates</span>
        <ChevronRight size={14} strokeWidth={1.75} color={COLOR.mutedForeground} style={ICON} />
        <span style={{ fontWeight: 500 }}>{title}</span>
      </div>
      <div style={{ position: "absolute", left: 32, right: 32, top: WINDOW.header + 52, height: 40, display: "flex", alignItems: "center", gap: 12 }}>
        <span
          style={{
            width: 36,
            height: 36,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 9,
            border: `1px solid ${COLOR.border}`,
            background: COLOR.muted
          }}
        >
          <Folder size={18} strokeWidth={1.75} style={ICON} />
        </span>
        <span style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em" }}>{title}</span>
        <span data-scene-anchor="template-visibility">
          <Pill pop={visibilityPop}>
            <PillIcon size={13} strokeWidth={1.75} style={ICON} />
            {pill.label}
          </Pill>
        </span>
        <Pill isMono>v1 current</Pill>
        <span style={{ flex: 1 }} />
        <span style={buttonStyle("outline", { width: 36, height: 36, padding: 0, borderRadius: 9999 })}>
          <Star size={15} strokeWidth={1.75} style={ICON} />
        </span>
        <span
          data-scene-anchor="template-share"
          style={buttonStyle("outline", {
            height: 36,
            background: `color-mix(in oklab, ${COLOR.muted} ${Math.round(shareHighlight * 100)}%, ${COLOR.background})`,
            boxShadow: shareHighlight > 0 ? `0 0 0 ${3 * shareHighlight}px color-mix(in oklab, ${COLOR.foreground} 10%, transparent)` : "none",
            transform: `scale(${1 - 0.05 * sharePress})`
          })}
        >
          <Share2 size={14} strokeWidth={1.75} style={ICON} />
          Share
        </span>
        <span style={buttonStyle("outline", { height: 36 })}>
          <PenLine size={14} strokeWidth={1.75} style={ICON} />
          Edit configuration
        </span>
        <span style={buttonStyle("primary", { height: 36 })}>
          Deploy
          <ArrowRight size={14} strokeWidth={1.75} style={ICON} />
        </span>
      </div>
      <span style={{ position: "absolute", left: 32, top: WINDOW.header + 106, fontSize: 14, color: COLOR.mutedForeground }}>{summary}</span>
      <span style={{ position: "absolute", left: 32, top: WINDOW.header + 132, fontSize: 12.5, color: COLOR.mutedForeground }}>
        {visibility === "public" ? "In the gallery · Anyone can deploy and fork it" : `Members of the ${title} project`}
      </span>
      <div
        style={{
          position: "absolute",
          left: 32,
          right: 334,
          top: WINDOW.header + 172,
          height: 40,
          display: "flex",
          gap: 28,
          borderBottom: `1px solid ${COLOR.border}`
        }}
      >
        {["README", "Configuration", "Versions"].map((tab, index) => (
          <span
            key={tab}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 13.5,
              fontWeight: 500,
              color: index === 0 ? COLOR.foreground : COLOR.mutedForeground,
              borderBottom: index === 0 ? `2px solid ${COLOR.foreground}` : "2px solid transparent"
            }}
          >
            {tab}
            {tab === "Versions" && <span style={{ fontFamily: MONO, fontSize: 11, color: COLOR.mutedForeground }}>1</span>}
          </span>
        ))}
      </div>
      <div
        style={{
          position: "absolute",
          left: 32,
          right: 334,
          top: WINDOW.header + 232,
          height: 150,
          borderRadius: 14,
          border: `1px solid ${COLOR.border}`,
          background: COLOR.card,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 13.5,
          color: COLOR.mutedForeground
        }}
      >
        No README yet
      </div>
      <PublisherCard organization={organization} />
      <SidekickTopNav organization={organization} active="Templates" />
    </>
  );
}

type ShareOption = { id: SceneVisibility | "organization"; icon: LucideIcon; title: string; description: string };

function shareOptionsFor(organization: SceneOrganization): ShareOption[] {
  return [
    { id: "private", icon: Folder, title: "Private", description: "Members of its project." },
    { id: "organization", icon: Building2, title: "Organization", description: `Everyone in ${organization.name}.` },
    { id: "public", icon: Globe, title: "Public", description: `In the gallery under ${organization.name}.` }
  ];
}

type ShareOptionsProps = { organization: SceneOrganization; current: SceneVisibility; selected: SceneVisibility; hovered?: SceneVisibility; press: number };

export function SceneShareOptions({ organization, current, selected, hovered, press }: ShareOptionsProps) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
      {shareOptionsFor(organization).map(option => {
        const isSelected = option.id === selected;
        const isHovered = option.id === hovered;
        const Icon = option.icon;
        return (
          <span
            key={option.id}
            data-scene-anchor={`share-${option.id}`}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              padding: "10px 10px 12px",
              borderRadius: 10,
              border: `1px solid ${isSelected ? COLOR.foreground : COLOR.border}`,
              background: isHovered && !isSelected ? COLOR.muted : COLOR.background,
              transform: `scale(${isHovered ? 1 - 0.03 * press : 1})`
            }}
          >
            <span
              style={{
                width: 14,
                height: 14,
                marginTop: 2,
                flexShrink: 0,
                borderRadius: 9999,
                border: `1.5px solid ${isSelected ? COLOR.foreground : COLOR.mutedForeground}`,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center"
              }}
            >
              {isSelected && <span style={{ width: 7, height: 7, borderRadius: 9999, background: COLOR.foreground }} />}
            </span>
            <span style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12.5, fontWeight: 600 }}>
                <Icon size={13} strokeWidth={1.75} style={ICON} />
                {option.title}
                {option.id === current && (
                  <span
                    style={{
                      padding: "0 4px",
                      borderRadius: 5,
                      border: `1px solid ${COLOR.border}`,
                      fontSize: 9.5,
                      fontWeight: 500,
                      color: COLOR.mutedForeground
                    }}
                  >
                    Current
                  </span>
                )}
              </span>
              <span style={{ fontSize: 10.5, lineHeight: "14px", color: COLOR.mutedForeground, whiteSpace: "normal" }}>{option.description}</span>
            </span>
          </span>
        );
      })}
    </div>
  );
}

export type PublishCheck = { label: string; appear: number; isPassed: boolean };

export function ScenePublishChecks({ checks, expand, spinnerTurn }: { checks: PublishCheck[]; expand: number; spinnerTurn: number }) {
  const rowHeight = 30;
  const fullHeight = 26 + checks.length * rowHeight + 2;
  return (
    <div style={{ height: mix(0, fullHeight, expand), marginTop: mix(-12, 0, expand), overflow: "hidden", opacity: expand }}>
      <span style={{ height: 20, display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, fontWeight: 600 }}>
        Publish checks
        <span style={{ fontSize: 11, fontWeight: 400, color: COLOR.mutedForeground }}>Ran just now</span>
      </span>
      <div style={{ marginTop: 6, borderRadius: 10, border: `1px solid ${COLOR.border}`, background: COLOR.card }}>
        {checks.map((check, index) => (
          <span
            key={check.label}
            style={{
              height: rowHeight,
              display: "flex",
              alignItems: "center",
              gap: 9,
              padding: "0 12px",
              fontSize: 12,
              fontWeight: 500,
              borderTop: index ? `1px solid ${COLOR.border}` : "none",
              opacity: mix(0.35, 1, clamp(check.appear))
            }}
          >
            {check.isPassed ? (
              <span
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 9999,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: "rgba(16,185,129,0.14)",
                  color: GREEN
                }}
              >
                <Check size={11} strokeWidth={2.5} style={ICON} />
              </span>
            ) : (
              <LoaderCircle size={16} strokeWidth={1.75} color={COLOR.mutedForeground} style={{ ...ICON, transform: `rotate(${spinnerTurn * 360}deg)` }} />
            )}
            {check.label}
          </span>
        ))}
      </div>
    </div>
  );
}
