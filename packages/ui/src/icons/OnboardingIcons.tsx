import * as React from 'react';

function sanitizeId(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned || fallback;
}

export interface OnboardingIconProps {
  size?: number;
  className?: string;
}

/**
 * Faceted origami cloud + swift wing crest for the official Cloud Relay badge.
 */
export function CloudBadgeSwiftIcon({ size = 14, className }: OnboardingIconProps): React.ReactElement {
  const uid = sanitizeId(React.useId(), 'hf-cloud-badge');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${uid}-g`} x1="2" y1="6" x2="22" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#255CD1" />
          <stop offset="55%" stopColor="#1D8FE1" />
          <stop offset="100%" stopColor="#12B0A2" />
        </linearGradient>
      </defs>
      <path
        d="M7.2 19H17.4C19.95 19 22 16.98 22 14.48C22 12.22 20.32 10.35 18.14 10.02C17.46 6.86 14.66 4.5 11.3 4.5C7.44 4.5 4.3 7.6 4.3 11.42C4.3 11.67 4.32 11.92 4.35 12.16C2.96 12.82 2 14.23 2 15.86C2 17.6 3.42 19 5.18 19H7.2Z"
        fill={`url(#${uid}-g)`}
        fillOpacity="0.22"
        stroke={`url(#${uid}-g)`}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M9.4 15.8L17.4 9.1L12.6 14.8L14.4 17.2L9.4 15.8Z"
        fill={`url(#${uid}-g)`}
      />
      <path d="M7.6 13.7L17.4 9.1L11.7 13.4L7.6 13.7Z" fill="#FF6538" />
    </svg>
  );
}

/**
 * Multi-tone faceted globe + diagonal relay bridge icon representing zero-NAT traversal.
 */
export function RelayTunnelIcon({ size = 20, className }: OnboardingIconProps): React.ReactElement {
  const uid = sanitizeId(React.useId(), 'hf-relay-tunnel');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${uid}-beam`} x1="4" y1="16" x2="20" y2="8" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3B82F6" />
          <stop offset="100%" stopColor="#12B0A2" />
        </linearGradient>
      </defs>
      <circle
        cx="12"
        cy="12"
        r="8.2"
        fill="#255CD1"
        fillOpacity="0.14"
        stroke="#255CD1"
        strokeOpacity="0.58"
        strokeWidth="1.4"
      />
      <ellipse
        cx="12"
        cy="12"
        rx="4"
        ry="8.2"
        stroke="#255CD1"
        strokeOpacity="0.45"
        strokeWidth="1.2"
      />
      <path d="M4.2 12H19.8" stroke="#255CD1" strokeOpacity="0.38" strokeWidth="1.2" />
      <path
        d="M4.6 15.8C8.2 10.6 13.4 8.2 19.4 8.2"
        stroke={`url(#${uid}-beam)`}
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx="5" cy="15.6" r="2.2" fill="#3B82F6" />
      <circle cx="19" cy="8.4" r="2.3" fill="#12B0A2" />
    </svg>
  );
}

/**
 * Multi-tone faceted desktop + mobile sync icon representing bind-once auto-discovery.
 */
export function MultiDeviceSyncIcon({ size = 20, className }: OnboardingIconProps): React.ReactElement {
  const uid = sanitizeId(React.useId(), 'hf-multi-sync');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${uid}-warm`} x1="4" y1="5" x2="20" y2="19" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FF6538" />
          <stop offset="100%" stopColor="#F7AD2A" />
        </linearGradient>
      </defs>
      <rect
        x="2.5"
        y="4.5"
        width="14.5"
        height="11"
        rx="2.2"
        fill="#255CD1"
        fillOpacity="0.16"
        stroke="#255CD1"
        strokeWidth="1.5"
      />
      <path d="M6.8 18.5H12.4" stroke="#255CD1" strokeWidth="1.5" strokeLinecap="round" />
      <rect
        x="14.2"
        y="8.8"
        width="7.3"
        height="11.2"
        rx="1.8"
        fill={`url(#${uid}-warm)`}
        fillOpacity="0.24"
        stroke={`url(#${uid}-warm)`}
        strokeWidth="1.5"
      />
      <circle cx="17.85" cy="17.6" r="0.85" fill="#FF6538" />
      <path
        d="M7.2 10.2C8.9 8.1 12.1 7.9 14.2 9.4"
        stroke={`url(#${uid}-warm)`}
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path d="M13.8 7.5L15.1 9.8L12.5 9.9L13.8 7.5Z" fill="#FF6538" />
    </svg>
  );
}

/**
 * Two-facet Bauhaus origami security shield with inlaid warm-gold lock core.
 */
export function ZeroKnowledgeShieldIcon({ size = 20, className }: OnboardingIconProps): React.ReactElement {
  const uid = sanitizeId(React.useId(), 'hf-zk-shield');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${uid}-left`} x1="4" y1="3" x2="12" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#14B8A6" />
          <stop offset="100%" stopColor="#0D9488" />
        </linearGradient>
        <linearGradient id={`${uid}-right`} x1="12" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0F766E" />
          <stop offset="100%" stopColor="#0A857C" />
        </linearGradient>
      </defs>
      <path
        d="M12 2.8L4.5 6.1V11.8C4.5 16.45 7.7 20.55 12 21.7V2.8Z"
        fill={`url(#${uid}-left)`}
        fillOpacity="0.92"
      />
      <path
        d="M12 2.8L19.5 6.1V11.8C19.5 16.45 16.3 20.55 12 21.7V2.8Z"
        fill={`url(#${uid}-right)`}
        fillOpacity="0.95"
      />
      <path
        d="M9.6 11.4V9.8C9.6 8.47 10.67 7.4 12 7.4C13.33 7.4 14.4 8.47 14.4 9.8V11.4"
        stroke="#FFD056"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <rect x="8.8" y="11.2" width="6.4" height="5" rx="1.3" fill="#FFD056" />
      <circle cx="12" cy="13.7" r="0.9" fill="#0F766E" />
    </svg>
  );
}

export interface CloudRelayTopologyArtProps {
  deviceLabel: string;
  relayLabel: string;
  gatewayLabel: string;
  className?: string;
}

/**
 * Compact 3-node encrypted relay visual strip bridging Device -> Cloud Relay -> Local Gateway.
 */
export function CloudRelayTopologyArt({
  deviceLabel,
  relayLabel,
  gatewayLabel,
  className,
}: CloudRelayTopologyArtProps): React.ReactElement {
  const uid = sanitizeId(React.useId(), 'hf-topo-art');
  return (
    <div className={className} aria-hidden="true">
      <svg
        width="100%"
        height="56"
        viewBox="0 0 360 56"
        fill="none"
        focusable="false"
        style={{ display: 'block', overflow: 'visible' }}
      >
        <defs>
          <linearGradient id={`${uid}-beam`} x1="56" y1="18" x2="304" y2="18" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#3B82F6" />
            <stop offset="50%" stopColor="#1D8FE1" />
            <stop offset="100%" stopColor="#12B0A2" />
          </linearGradient>
        </defs>

        {/* Left Node: Laptop / Phone */}
        <g transform="translate(18, 4)">
          <rect
            x="4"
            y="2"
            width="28"
            height="18"
            rx="3"
            fill="#255CD1"
            fillOpacity="0.1"
            stroke="currentColor"
            strokeOpacity="0.55"
            strokeWidth="1.4"
          />
          <path d="M1 23H35" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.4" strokeLinecap="round" />
          <rect
            x="24"
            y="9"
            width="11"
            height="16"
            rx="2"
            fill="var(--popover, #ffffff)"
            stroke="#3B82F6"
            strokeWidth="1.4"
          />
          <circle cx="29.5" cy="22.2" r="0.9" fill="#3B82F6" />
        </g>

        {/* Connecting encrypted tunnel beams */}
        <path
          d="M62 18H146"
          stroke={`url(#${uid}-beam)`}
          strokeWidth="1.8"
          strokeDasharray="4 3"
          strokeLinecap="round"
        />
        <path
          d="M214 18H298"
          stroke={`url(#${uid}-beam)`}
          strokeWidth="1.8"
          strokeDasharray="4 3"
          strokeLinecap="round"
        />
        <path d="M102 14.5L106.5 18L102 21.5" stroke="#3B82F6" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M254 14.5L258.5 18L254 21.5" stroke="#12B0A2" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />

        {/* Center Node: Encrypted Cloud Swift Crest */}
        <g transform="translate(152, 6)">
          <rect
            x="0"
            y="0"
            width="56"
            height="24"
            rx="12"
            fill="#255CD1"
            fillOpacity="0.14"
            stroke={`url(#${uid}-beam)`}
            strokeWidth="1.3"
          />
          <path d="M14.5 17.5L25.5 8.5L21 14.8L23.5 18.2L14.5 17.5Z" fill="#3B82F6" />
          <path d="M12.5 15L25.5 8.5L18.8 13.6L12.5 15Z" fill="#FF6538" />
          <path d="M30 8.5L38 11.3V14.7C38 17.2 35.8 19.3 33.8 20.1C31.8 19.3 29.6 17.2 29.6 14.7V11.3L30 8.5Z" fill="#12B0A2" />
          <circle cx="33.8" cy="14.2" r="1.4" fill="#FFD056" />
        </g>

        {/* Right Node: Local Gateway */}
        <g transform="translate(304, 4)">
          <rect
            x="2"
            y="2"
            width="32"
            height="10"
            rx="2.5"
            fill="#12B0A2"
            fillOpacity="0.12"
            stroke="currentColor"
            strokeOpacity="0.55"
            strokeWidth="1.4"
          />
          <rect
            x="2"
            y="15"
            width="32"
            height="10"
            rx="2.5"
            fill="#12B0A2"
            fillOpacity="0.08"
            stroke="currentColor"
            strokeOpacity="0.55"
            strokeWidth="1.4"
          />
          <circle cx="8" cy="7" r="1.6" fill="#10B981" />
          <circle cx="8" cy="20" r="1.6" fill="#10B981" />
          <path d="M14 7H28" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M14 20H24" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.4" strokeLinecap="round" />
        </g>

        {/* Node Captions */}
        <text
          x="36"
          y="50"
          textAnchor="middle"
          fill="currentColor"
          fillOpacity="0.68"
          fontSize="10.5"
          fontWeight="500"
        >
          {deviceLabel}
        </text>
        <text
          x="180"
          y="50"
          textAnchor="middle"
          fill="var(--badge-ts-text, #255CD1)"
          fontSize="10.5"
          fontWeight="600"
        >
          {relayLabel}
        </text>
        <text
          x="322"
          y="50"
          textAnchor="middle"
          fill="currentColor"
          fillOpacity="0.68"
          fontSize="10.5"
          fontWeight="500"
        >
          {gatewayLabel}
        </text>
      </svg>
    </div>
  );
}
