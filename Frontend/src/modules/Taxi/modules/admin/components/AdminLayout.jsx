import React, { useEffect, useMemo, useRef, useState, Suspense } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { prefetchFoodAdmin } from '@/shared/utils/activeModule.js';
import { canSeeAdminModule } from '@/shared/utils/adminHome.js';
import AdminModuleSwitcher from '@/shared/components/admin/AdminModuleSwitcher';
import AdminSidebarBrand, { RailCollapseButton } from '@/shared/components/admin/AdminSidebarBrand.jsx';
import {
  railClass, railHeaderClass, railNavClass, navRowClass, navIconClass, navSubRowClass,
  navSectionLabelClass, navCountClass, navDotClass, railSearchInputClass, railSearchIconClass,
  railSearchClearClass, railEmptyState, RAIL_SCROLLBAR_CSS,
} from '@/shared/components/admin/adminShell.js';
import { socketService } from '../../../shared/api/socket';
import { useSettings } from '../../../shared/context/SettingsContext';
import { getSupportConversations, markSupportMessagesRead } from '../../shared/chat/chatApi';
import { adminService } from '../services/adminService';
import { adminSupportService } from '../../shared/services/supportTicketService';
import { hasAdminPermission } from '../constants/adminAccess';
import { taxiFeatureForPath, useTaxiFeatures } from '../../../shared/taxiFeatures';
import {
  clearUnifiedAdminSession,
  getUnifiedAdminProfile,
  syncAdminSessionBridge,
} from '../services/adminSession';
import toast from 'react-hot-toast';
import {
  Ban,
  BarChart3,
  Bell,
  Briefcase,
  Car,
  Bus,
  Code2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Globe,
  Home,
  IndianRupee,
  Layers,
  Loader2,
  LogOut,
  MapPin,
  MessageCircle,
  Monitor,
  Package,
  PlusCircle,
  Search,
  Settings,
  Settings2,
  Share2,
  ShieldCheck,
  Smartphone,
  Star,
  Trash2,
  TrendingUp,
  UserCog,
  Users,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs) {
  return twMerge(clsx(inputs));
}

const SIDEBAR_EXPANSION_STORAGE_KEY = 'adminSidebarExpandedGroups';
const NOTIFICATION_DISMISS_STORAGE_KEY = 'adminNotificationDismissals';

const pathMatches = (pathname, targetPath) =>
  pathname === targetPath || pathname.startsWith(`${targetPath}/`);

const hasActiveChild = (pathname, items = []) =>
  items.some((item) => {
    if (item.path && pathMatches(pathname, item.path)) return true;
    if (item.subItems) return hasActiveChild(pathname, item.subItems);
    return false;
  });

const flattenItems = (sections = []) =>
  sections.flatMap((section) => section.items ?? []);

const flattenSearchEntries = (items = [], parentLabels = []) =>
  items.flatMap((item) => {
    const currentTrail = [...parentLabels, item.label].filter(Boolean);

    if (item.path) {
      return [
        {
          label: item.label,
          path: item.path,
          trail: parentLabels,
          keywords: currentTrail.join(' ').toLowerCase(),
        },
      ];
    }

    if (item.subItems) {
      return flattenSearchEntries(item.subItems, currentTrail);
    }

    return [];
  });

const filterSidebarItemsBySearch = (items = [], query = '') => {
  if (!query) return items;

  return items.flatMap((item) => {
    const labelMatch = String(item.label || '').toLowerCase().includes(query);

    if (item.subItems) {
      const filteredChildren = filterSidebarItemsBySearch(item.subItems, query);
      if (labelMatch) return [item];
      if (filteredChildren.length > 0) return [{ ...item, subItems: filteredChildren }];
      return [];
    }

    return labelMatch ? [item] : [];
  });
};

const readAdminProfile = () => {
  if (typeof window === 'undefined') {
    return { admin_type: 'superadmin', permissions: ['*'], name: 'Admin' };
  }

  try {
    const parsed = getUnifiedAdminProfile();
    return parsed || { admin_type: 'superadmin', permissions: ['*'], name: 'Admin' };
  } catch {
    return { admin_type: 'superadmin', permissions: ['*'], name: 'Admin' };
  }
};

// An item tagged `feature` shows while any of its developer flags is on.
const isFeatureItemOn = (item, taxiFeatures) => {
  if (!item.feature) return true;
  const keys = Array.isArray(item.feature) ? item.feature : [item.feature];
  return keys.some((key) => taxiFeatures?.[key] !== false);
};

const filterSidebarItemsByAccess = (items = [], adminProfile = {}, taxiFeatures = {}) =>
  items.flatMap((item) => {
    if (!isFeatureItemOn(item, taxiFeatures)) return [];
    const selfAllowed = !item.permission || hasAdminPermission(adminProfile, item.permission);

    if (item.subItems) {
      const filteredSubItems = filterSidebarItemsByAccess(item.subItems, adminProfile, taxiFeatures);
      if (!selfAllowed && filteredSubItems.length === 0) {
        return [];
      }
      if (filteredSubItems.length === 0) {
        return [];
      }
      return [{ ...item, subItems: filteredSubItems }];
    }

    return selfAllowed ? [item] : [];
  });

const filterSidebarSectionsByAccess = (sections = [], adminProfile = {}, taxiFeatures = {}) =>
  sections
    .filter((section) => !section.developerOnly || adminProfile?.isDeveloper === true)
    .map((section) => ({
      ...section,
      items: filterSidebarItemsByAccess(section.items || [], adminProfile, taxiFeatures),
    }))
    .filter((section) => section.items.length > 0);

const NOTIFICATION_PAGE_SIZE = 5;

const readDismissedNotifications = () => {
  if (typeof window === 'undefined') {
    return { ride_requests: [], bookings: [], chats: [], joining: [], tickets: [] };
  }

  try {
    const saved = window.localStorage.getItem(NOTIFICATION_DISMISS_STORAGE_KEY);
    const parsed = saved ? JSON.parse(saved) : {};

    return {
      ride_requests: Array.isArray(parsed?.ride_requests) ? parsed.ride_requests : [],
      bookings: Array.isArray(parsed?.bookings) ? parsed.bookings : [],
      chats: Array.isArray(parsed?.chats) ? parsed.chats : [],
      joining: Array.isArray(parsed?.joining) ? parsed.joining : [],
      tickets: Array.isArray(parsed?.tickets) ? parsed.tickets : [],
    };
  } catch {
    return { ride_requests: [], bookings: [], chats: [], joining: [], tickets: [] };
  }
};

const getNotificationEntryId = (tab, item = {}) => {
  if (tab === 'ride_requests') {
    return String(item.id || item.requestId || '').trim();
  }

  if (tab === 'bookings') {
    return String(item._id || item.id || item.booking_reference || '').trim();
  }

  return String(item.id || '').trim();
};

const dedupeAdminChatNotifications = (items = []) => {
  const seen = new Set();

  return items.filter((item) => {
    const key = String(item.id || '').trim();

    if (!key || seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
};

const formatRelativeAdminTime = (value) => {
  const date = value ? new Date(value) : null;

  if (!date || Number.isNaN(date.getTime())) {
    return 'Just now';
  }

  const diffMs = Date.now() - date.getTime();
  const diffMinutes = Math.max(1, Math.floor(diffMs / 60000));

  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) {
    return `${diffDays}d ago`;
  }

  return date.toLocaleDateString();
};

const looksLikeCoordinateLabel = (value = '') =>
  /^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(String(value || '').trim());

const formatAdminNotificationLocation = (value, fallback) => {
  const text = String(value || '').trim();

  if (!text || looksLikeCoordinateLabel(text)) {
    return fallback;
  }

  return text;
};

const resolvePageTitle = (pathname, sections, appName) => {
  const findLabel = (items = []) => {
    for (const item of items) {
      if (item.path && pathMatches(pathname, item.path)) return item.label;
      if (item.subItems) {
        const nested = findLabel(item.subItems);
        if (nested) return nested;
      }
    }
    return null;
  };

  const label = findLabel(flattenItems(sections));
  if (label) return label;
  if (pathname.includes('/settings')) return 'Settings';
  if (pathname.includes('/reports')) return 'Reports';
  return `${appName || 'App'} Admin`;
};

const normalizeHexColor = (value, fallback = '') => {
  const trimmed = String(value || '').trim();
  if (!trimmed) return fallback;

  const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  const shortHexMatch = withHash.match(/^#([0-9a-fA-F]{3})$/);
  if (shortHexMatch) {
    const [r, g, b] = shortHexMatch[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }

  if (/^#([0-9a-fA-F]{6})$/.test(withHash)) {
    return withHash.toUpperCase();
  }

  return fallback;
};

const getSidebarItemCount = (item, unreadCountsByPath = {}) => {
  if (item?.path) {
    return Math.max(0, Number(unreadCountsByPath[item.path] || 0));
  }

  if (Array.isArray(item?.subItems)) {
    return item.subItems.reduce((sum, child) => sum + getSidebarItemCount(child, unreadCountsByPath), 0);
  }

  return 0;
};

const SidebarBadge = ({ count }) => {
  if (count <= 0) {
    return null;
  }

  return <span className={navCountClass}>{count > 99 ? '99+' : count}</span>;
};

const SidebarItem = ({ icon, label, path, isCollapsed, unreadCount = 0 }) => (
  <NavLink
    to={path}
    end
    title={isCollapsed ? label : undefined}
    className={({ isActive }) => navRowClass(isActive, isCollapsed)}
  >
    {({ isActive }) => (
      <>
        {React.createElement(icon, { strokeWidth: 1.5, className: navIconClass(isActive) })}
        {!isCollapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
        {!isCollapsed && <SidebarBadge count={unreadCount} />}
        {isCollapsed && unreadCount > 0 && <span className={navDotClass} />}
      </>
    )}
  </NavLink>
);

const SidebarGroup = ({
  icon,
  label,
  subItems,
  isCollapsed,
  pathname,
  forceOpen = false,
  groupKey,
  expandedGroups,
  setExpandedGroups,
  sidebarTextColor,
  unreadCountsByPath,
}) => {
  const isActive = hasActiveChild(pathname, subItems);
  const isOpen = expandedGroups.includes(groupKey);
  const isExpanded = forceOpen || isOpen;
  const unreadCount = subItems.reduce((sum, item) => sum + getSidebarItemCount(item, unreadCountsByPath), 0);
  const toggleGroup = () => {
    setExpandedGroups((current) =>
      current.includes(groupKey)
        ? current.filter((key) => key !== groupKey)
        : [...current, groupKey]
    );
  };

  return (
    <div className="space-y-0.5">
      <button
        type="button"
        onClick={toggleGroup}
        title={isCollapsed ? label : undefined}
        aria-expanded={isExpanded}
        className={navRowClass(isActive && !isExpanded, isCollapsed)}
      >
        {React.createElement(icon, { strokeWidth: 1.5, className: navIconClass(isActive) })}
        {!isCollapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
        {!isCollapsed && <SidebarBadge count={unreadCount} />}
        {!isCollapsed && (
          <ChevronRight size={14} strokeWidth={1.5} className={cn("shrink-0 text-neutral-500 transition-transform duration-150", isExpanded && "rotate-90")} />
        )}
        {isCollapsed && unreadCount > 0 && <span className={navDotClass} />}
      </button>

      {!isCollapsed && isExpanded && (
        <div className="space-y-0.5">
          {subItems.map((item) =>
            item.subItems ? (
              <NestedGroup
                key={item.label}
                label={item.label}
                subItems={item.subItems}
                pathname={pathname}
                forceOpen={forceOpen}
                groupKey={`${groupKey}:${item.label}`}
                expandedGroups={expandedGroups}
                setExpandedGroups={setExpandedGroups}
                sidebarTextColor={sidebarTextColor}
                unreadCountsByPath={unreadCountsByPath}
              />
            ) : (
              <NavLink
                key={item.path}
                to={item.path}
                end
                className={({ isActive: childActive }) => navSubRowClass(childActive)}
              >
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                <SidebarBadge count={getSidebarItemCount(item, unreadCountsByPath)} />
              </NavLink>
            )
          )}
        </div>
      )}
    </div>
  );
};

const NestedGroup = ({
  label,
  subItems,
  pathname,
  forceOpen = false,
  groupKey,
  expandedGroups,
  setExpandedGroups,
  sidebarTextColor,
  unreadCountsByPath,
}) => {
  const isActive = hasActiveChild(pathname, subItems);
  const isOpen = expandedGroups.includes(groupKey);
  const isExpanded = forceOpen || isOpen;
  const unreadCount = subItems.reduce((sum, item) => sum + getSidebarItemCount(item, unreadCountsByPath), 0);
  const toggleGroup = () => {
    setExpandedGroups((current) =>
      current.includes(groupKey)
        ? current.filter((key) => key !== groupKey)
        : [...current, groupKey]
    );
  };

  return (
    <div className="space-y-0.5">
      <button
        type="button"
        onClick={toggleGroup}
        aria-expanded={isExpanded}
        className={cn(navSubRowClass(false), "w-full text-left", (isActive || isExpanded) && "text-neutral-100")}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <SidebarBadge count={unreadCount} />
        <ChevronRight size={12} strokeWidth={1.5} className={cn("shrink-0 text-neutral-500 transition-transform duration-150", isExpanded && "rotate-90")} />
      </button>

      {isExpanded && (
        <div className="space-y-0.5">
          {subItems.map((item) => (
            <NavLink
              key={item.path}
              to={item.path}
              end
              className={({ isActive: childActive }) =>
                cn(navSubRowClass(childActive), "pl-12")
              }
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <SidebarBadge count={getSidebarItemCount(item, unreadCountsByPath)} />
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
};

const AdminContentSkeleton = () => (
  <div className="w-full flex-1 min-h-[500px] space-y-6 animate-in fade-in duration-300">
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/60 relative">
      <div className="h-full w-2/5 rounded-full bg-neutral-300 animate-pulse" />
    </div>
    <div className="flex items-center justify-between rounded-3xl border border-slate-100 bg-white p-6 shadow-sm">
      <div className="space-y-2">
        <div className="h-6 w-48 rounded-lg bg-slate-200/80 animate-pulse" />
        <div className="h-4 w-72 rounded-lg bg-slate-100 animate-pulse" />
      </div>
      <div className="h-10 w-32 rounded-xl bg-slate-200/80 animate-pulse" />
    </div>
    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
      {[1, 2, 3].map((item) => (
        <div key={item} className="rounded-2xl border border-slate-100 bg-white p-5 shadow-sm space-y-3">
          <div className="h-4 w-24 rounded bg-slate-100 animate-pulse" />
          <div className="h-8 w-16 rounded-lg bg-slate-200/80 animate-pulse" />
        </div>
      ))}
    </div>
    <div className="min-h-[320px] rounded-3xl border border-slate-100 bg-white p-8 shadow-sm flex flex-col items-center justify-center gap-4">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
        <Loader2 size={24} className="animate-spin text-indigo-600" />
      </div>
      <p className="text-xs text-slate-400">Loading</p>
    </div>
  </div>
);

const AdminLayout = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { settings } = useSettings();
  const adminThemeColor = normalizeHexColor(settings.customization?.admin_theme_color, '#405189');
  const sidebarTextColor = normalizeHexColor(settings.customization?.sidebar_text_color, '#CBD5E1');
  const [isSidebarOpen] = useState(true);
  const [isCollapsed, setCollapsed] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [notificationTab, setNotificationTab] = useState('ride_requests');
  const [searchTerm, setSearchTerm] = useState('');
  const [sidebarSearchQuery, setSidebarSearchQuery] = useState('');
  const [rideRequestFeed, setRideRequestFeed] = useState({
    results: [],
    paginator: { current_page: 1, last_page: 1, total: 0 },
  });
  const [bookingsFeed, setBookingsFeed] = useState([]);
  const [chatNotifications, setChatNotifications] = useState([]);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  // Drivers waiting for approval and open support tickets. Polled even while
  // the bell is closed so the red dot appears on its own.
  const [joiningFeed, setJoiningFeed] = useState([]);
  const [ticketFeed, setTicketFeed] = useState([]);
  const [rideRequestPage, setRideRequestPage] = useState(1);
  const [bookingPage, setBookingPage] = useState(1);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [dismissedNotifications, setDismissedNotifications] = useState(() => readDismissedNotifications());
  const [expandedSidebarGroups, setExpandedSidebarGroups] = useState(() => {
    if (typeof window === 'undefined') {
      return [];
    }

    try {
      const saved = window.localStorage.getItem(SIDEBAR_EXPANSION_STORAGE_KEY);
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const userMenuRef = useRef(null);
  const notificationsMenuRef = useRef(null);
  const [adminProfile, setAdminProfile] = useState(() => readAdminProfile());
  const appName = settings.general?.app_name || 'App';

  // Which tabs to show is AdminModuleSwitcher's job now. This only needs to
  // know whether Food is reachable, so its chunk can be warmed on mount.
  const canReachFood = canSeeAdminModule(adminProfile, "food");

  useEffect(() => {
    if (canReachFood) prefetchFoodAdmin();
  }, [canReachFood]);


  useEffect(() => {
    const syncAdminProfile = () => setAdminProfile(readAdminProfile());
    window.addEventListener('storage', syncAdminProfile);
    syncAdminProfile();
    return () => window.removeEventListener('storage', syncAdminProfile);
  }, []);
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    window.localStorage.setItem(NOTIFICATION_DISMISS_STORAGE_KEY, JSON.stringify(dismissedNotifications));
  }, [dismissedNotifications]);

  const dismissedRideRequestSet = useMemo(
    () => new Set((dismissedNotifications.ride_requests || []).map((item) => String(item).trim()).filter(Boolean)),
    [dismissedNotifications],
  );

  const dismissedBookingSet = useMemo(
    () => new Set((dismissedNotifications.bookings || []).map((item) => String(item).trim()).filter(Boolean)),
    [dismissedNotifications],
  );

  const dismissedChatSet = useMemo(
    () => new Set((dismissedNotifications.chats || []).map((item) => String(item).trim()).filter(Boolean)),
    [dismissedNotifications],
  );

  const visibleRideRequestResults = useMemo(
    () => rideRequestFeed.results.filter((item) => !dismissedRideRequestSet.has(getNotificationEntryId('ride_requests', item))),
    [dismissedRideRequestSet, rideRequestFeed.results],
  );

  const visibleBookingsFeed = useMemo(
    () => bookingsFeed.filter((item) => !dismissedBookingSet.has(getNotificationEntryId('bookings', item))),
    [bookingsFeed, dismissedBookingSet],
  );

  const visibleChatNotifications = useMemo(
    () => chatNotifications.filter((item) => !dismissedChatSet.has(getNotificationEntryId('chats', item))),
    [chatNotifications, dismissedChatSet],
  );

  const visibleJoiningFeed = useMemo(() => {
    const dismissed = new Set((dismissedNotifications.joining || []).map(String));
    return joiningFeed.filter((item) => !dismissed.has(String(item.id)));
  }, [dismissedNotifications, joiningFeed]);

  const visibleTicketFeed = useMemo(() => {
    const dismissed = new Set((dismissedNotifications.tickets || []).map(String));
    return ticketFeed.filter((item) => !dismissed.has(String(item.id)));
  }, [dismissedNotifications, ticketFeed]);

  const dismissNotification = (tab, item) => {
    const id = getNotificationEntryId(tab, item);
    if (!id) return;

    setDismissedNotifications((current) => {
      const existingItems = Array.isArray(current?.[tab]) ? current[tab] : [];
      if (existingItems.includes(id)) {
        return current;
      }

      return {
        ...current,
        [tab]: [id, ...existingItems].slice(0, 500),
      };
    });
  };

  const dismissCurrentNotifications = () => {
    if (notificationTab === 'ride_requests') {
      visibleRideRequestResults.forEach((item) => dismissNotification('ride_requests', item));
      return;
    }

    if (notificationTab === 'bookings') {
      visibleBookingsFeed.forEach((item) => dismissNotification('bookings', item));
      return;
    }

    if (notificationTab === 'joining') {
      visibleJoiningFeed.forEach((item) => dismissNotification('joining', item));
      return;
    }

    if (notificationTab === 'tickets') {
      visibleTicketFeed.forEach((item) => dismissNotification('tickets', item));
      return;
    }

    visibleChatNotifications.forEach((item) => dismissNotification('chats', item));
  };

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    window.localStorage.setItem(
      SIDEBAR_EXPANSION_STORAGE_KEY,
      JSON.stringify(expandedSidebarGroups)
    );
  }, [expandedSidebarGroups]);

  const adminSections = useMemo(
    () => [
      {
        title: 'Home',
        items: [
          {
            icon: UserCog,
            label: 'Admin management',
            subItems: [
              { label: 'Admins', path: '/taxi/admin/management/admins', permission: 'subadmins.manage' },
            ],
          },
          { icon: Home, label: 'Dashboard', path: '/taxi/admin/dashboard', permission: 'dashboard.view' },
          { icon: IndianRupee, label: 'Admin earnings', path: '/taxi/admin/earnings', permission: 'earnings.view' },
          { icon: MessageCircle, label: 'Chat', path: '/taxi/admin/chat', permission: 'chat.view' },
          {
            icon: TrendingUp,
            label: 'Promotions management',
            subItems: [
              { label: 'Promo code', path: '/taxi/admin/promotions/promo-codes', permission: 'promotions.view' },
              { label: 'Push notifications', path: '/taxi/admin/promotions/send-notification', permission: 'promotions.view' },
              //{ label: 'Banner image', path: '/taxi/admin/promotions/banner-image', permission: 'promotions.view' },
            ],
          },
          {
            icon: IndianRupee,
            label: 'Price management',
            subItems: [
              { label: 'Service location', path: '/taxi/admin/pricing/service-location', permission: 'service_locations.view' },
              { label: 'Zone', path: '/taxi/admin/pricing/zone', permission: 'zones.view' },
              { label: 'Airport', path: '/taxi/admin/pricing/airport', permission: 'airports.view', feature: 'airport' },
              { label: 'App modules', path: '/taxi/admin/pricing/app-modules', permission: 'settings.view' },
              { label: 'Vehicle type', path: '/taxi/admin/pricing/vehicle-type', permission: 'vehicle_types.view' },
              { label: 'Rental package types', path: '/taxi/admin/pricing/rental-packages', permission: 'rental.view', feature: ['rental', 'outstation'] },
              { label: 'Package pricing', path: '/taxi/admin/pricing/package-pricing', permission: 'rental.view', feature: ['rental', 'outstation'] },
              { label: 'Set price', path: '/taxi/admin/pricing/set-price', permission: 'set_prices.view' },
            ],
          },
          {
            icon: MapPin,
            label: 'Geofencing',
            subItems: [
              { label: 'Heat map', path: '/taxi/admin/geo/heatmap', permission: 'geofencing.view' },
              { label: "God's Eye", path: '/taxi/admin/geo/gods-eye', permission: 'geofencing.view' },
              { label: 'Peak zone', path: '/taxi/admin/geo/peak-zone', permission: 'geofencing.view' },
            ],
          },
          { icon: Car, label: 'Trip requests', path: '/taxi/admin/trips', permission: 'trips.view' },
          { icon: Ban, label: 'Cancellation analytics', path: '/taxi/admin/cancellation-analytics', permission: 'dashboard.view' },
          { icon: Clock, label: 'Ongoing requests', path: '/taxi/admin/ongoing', permission: 'ongoing.view' },
        ],
      },
      {
        title: 'Users',
        items: [
          {
            icon: Users,
            label: 'Customer management',
            subItems: [
              { label: 'User list', path: '/taxi/admin/users', permission: 'users.view' },
              { label: 'Delete request users', path: '/taxi/admin/users/delete-requests', permission: 'users.view' },
              { label: 'User bulk upload', path: '/taxi/admin/users/bulk-upload', permission: 'users.view' },
            ],
          },
          { icon: Wallet, label: 'Wallet payment', path: '/taxi/admin/wallet/payment', permission: 'wallet.view' },
          {
            icon: Car,
            label: 'Driver management',
            subItems: [
              { label: 'Pending drivers', path: '/taxi/admin/drivers/pending', permission: 'drivers.view' },
              { label: 'Approved drivers', path: '/taxi/admin/drivers', permission: 'drivers.view' },
              { label: 'Active drivers', path: '/taxi/admin/drivers/active', permission: 'drivers.view' },
              { label: 'Drivers ratings', path: '/taxi/admin/drivers/ratings', permission: 'drivers.view' },
              {
                label: 'Driver wallet',
                subItems: [
                  { label: 'Withdrawal requests', path: '/taxi/admin/drivers/wallet/withdrawals', permission: 'wallet.view' },
                  { label: 'Negative balance drivers', path: '/taxi/admin/drivers/wallet/negative', permission: 'wallet.view' },
                ],
              },
              { label: 'Delete request drivers', path: '/taxi/admin/drivers/delete-requests', permission: 'drivers.view' },
              { label: 'Driver needed documents', path: '/taxi/admin/drivers/documents', permission: 'drivers.view' },
              { label: 'Driver bulk upload', path: '/taxi/admin/drivers/bulk-upload', permission: 'drivers.view' },
              { label: 'Payment methods', path: '/taxi/admin/drivers/payment-methods', permission: 'wallet.view' },
            ],
          },
          {
            icon: Share2,
            label: 'Referral management',
            subItems: [
              { label: 'Referral dashboard', path: '/taxi/admin/referrals/dashboard', permission: 'referrals.view' },
              { label: 'User referral settings', path: '/taxi/admin/referrals/user-settings', permission: 'referrals.view' },
              { label: 'Driver referral settings', path: '/taxi/admin/referrals/driver-settings', permission: 'referrals.view' },
            ],
          },
          {
            icon: FileText,
            label: 'Report',
            subItems: [
              { label: 'User report', path: '/taxi/admin/reports/user', permission: 'reports.view' },
              { label: 'Driver report', path: '/taxi/admin/reports/driver', permission: 'reports.view' },
              { label: 'Driver duty report', path: '/taxi/admin/reports/driver-duty', permission: 'reports.view' },
              { label: 'Finance report', path: '/taxi/admin/reports/finance', permission: 'reports.view' },
            ],
          },
          {
            icon: ShieldCheck,
            label: 'Support management',
            subItems: [
              { label: 'Ticket title', path: '/taxi/admin/support/ticket-title', permission: 'support.view' },
              { label: 'Support tickets', path: '/taxi/admin/support/tickets', permission: 'support.view' },
            ],
          },
        ],
      },
      {
        title: 'Settings',
        items: [
          {
            icon: Settings,
            label: 'Business settings',
            permission: 'settings.view',
            subItems: [
              { label: 'General settings', path: '/taxi/admin/settings/business/general', permission: 'settings.view' },
              { label: 'Transport ride settings', path: '/taxi/admin/settings/business/transport-ride', permission: 'settings.view' },
            ],
          },
          {
            icon: Smartphone,
            label: 'App settings',
            permission: 'settings.view',
            subItems: [
              { label: 'Wallet settings', path: '/taxi/admin/settings/app/wallet', permission: 'settings.view' },
              { label: 'Tip settings', path: '/taxi/admin/settings/app/tip', permission: 'settings.view' },
              { label: 'Mobile app landing/onboard screens settings', path: '/taxi/admin/settings/app/onboard', permission: 'settings.view' },
            ],
          },
          {
            icon: Settings2,
            label: 'Third-party settings',
            permission: 'settings.view',
            subItems: [
              { label: 'Payment gateway settings', path: '/taxi/admin/settings/third-party/payment', permission: 'settings.view' },
              { label: 'SMS gateway settings', path: '/taxi/admin/settings/third-party/sms', permission: 'settings.view' },
              { label: 'Firebase settings', path: '/taxi/admin/settings/third-party/firebase', permission: 'settings.view' },
              { label: 'Map and map APIs settings', path: '/taxi/admin/settings/third-party/map-apis', permission: 'settings.view' },
              { label: 'Mail configuration', path: '/taxi/admin/settings/third-party/mail', permission: 'settings.view' },
              // { label: 'Notification channel', path: '/taxi/admin/settings/third-party/notification-channel' },
            ],
          },
          // {
          //   icon: PlusCircle,
          //   label: 'Addons',
          //   subItems: [{ label: 'Dispatcher addons', path: '/taxi/admin/settings/addons/dispatcher' }],
          // },
        ],
      },
      {
        // Only isDeveloper accounts (scripts/seed-dev-admin.js) see this; the server
        // refuses everyone else on /admin/developer/* as well.
        title: 'Developer',
        developerOnly: true,
        items: [{ icon: Code2, label: 'Feature flags', path: '/taxi/admin/developer/feature-flags' }],
      },
    ],
    []
  );

  const isAdminChatRoute = pathMatches(location.pathname, '/taxi/admin/chat');
  const taxiFeatures = useTaxiFeatures();
  // Pages of a switched-off flow (Developer -> Feature flags) cannot be opened by URL either.
  const blockedAdminFeature = (() => {
    const path = location.pathname || '';
    if (/\/taxi\/admin\/developer(\/|$)/.test(path)) return adminProfile?.isDeveloper === true ? null : 'developer';
    if (/\/taxi\/admin\/pricing\/(rental-packages|package-pricing)|\/set-price\/packages/.test(path)) {
      return taxiFeatures.rental === false && taxiFeatures.outstation === false ? 'rental' : null;
    }
    const key = /\/taxi\/admin\//.test(path) ? taxiFeatureForPath(path) : null;
    return key && taxiFeatures[key] === false ? key : null;
  })();
  const sidebarSections = useMemo(
    () => filterSidebarSectionsByAccess(adminSections, adminProfile, taxiFeatures),
    [adminProfile, adminSections, taxiFeatures],
  );
  const unreadCountsByPath = useMemo(
    () => ({
      '/taxi/admin/chat': chatUnreadCount,
    }),
    [chatUnreadCount],
  );
  useEffect(() => {
    const activeKeys = [];
    const traverse = (items, parentKey) => {
      items.forEach((item) => {
        if (item.subItems) {
          const currentKey = parentKey ? `${parentKey}:${item.label}` : item.label;
          if (hasActiveChild(location.pathname, item.subItems)) {
            activeKeys.push(currentKey);
          }
          traverse(item.subItems, currentKey);
        }
      });
    };

    sidebarSections.forEach((section) => {
      traverse(section.items, section.title);
    });

    if (activeKeys.length > 0) {
      setExpandedSidebarGroups((current) => {
        const next = [...current];
        let changed = false;
        activeKeys.forEach((key) => {
          if (!next.includes(key)) {
            next.push(key);
            changed = true;
          }
        });
        return changed ? next : current;
      });
    }
  }, [location.pathname, sidebarSections]);

  const visibleSidebarSections = useMemo(() => {
    const query = sidebarSearchQuery.toLowerCase().trim();
    if (!query) return sidebarSections;

    return sidebarSections
      .map((section) => ({
        ...section,
        items: filterSidebarItemsBySearch(section.items || [], query),
      }))
      .filter((section) => section.items.length > 0);
  }, [sidebarSearchQuery, sidebarSections]);

  const pageTitle = resolvePageTitle(location.pathname, sidebarSections, appName);
  const searchEntries = useMemo(() => flattenSearchEntries(flattenItems(sidebarSections)), [sidebarSections]);
  const filteredSearchEntries = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    if (!query) {
      return searchEntries.slice(0, 10);
    }

    return searchEntries
      .filter((entry) => entry.keywords.includes(query) || entry.path.toLowerCase().includes(query))
      .slice(0, 14);
  }, [searchEntries, searchTerm]);

  const pagedBookings = useMemo(() => {
    const total = visibleBookingsFeed.length;
    const lastPage = Math.max(1, Math.ceil(total / NOTIFICATION_PAGE_SIZE));
    const currentPage = Math.min(bookingPage, lastPage);
    const start = (currentPage - 1) * NOTIFICATION_PAGE_SIZE;

    return {
      results: visibleBookingsFeed.slice(start, start + NOTIFICATION_PAGE_SIZE),
      paginator: {
        current_page: currentPage,
        last_page: lastPage,
        total,
      },
    };
  }, [bookingPage, visibleBookingsFeed]);

  const activeNotificationMeta =
    notificationTab === 'ride_requests'
      ? rideRequestFeed.paginator
      : notificationTab === 'bookings'
        ? pagedBookings.paginator
        : { current_page: 1, last_page: 1, total: chatNotifications.length };

  const totalNotificationItems =
    Math.max(0, Number(rideRequestFeed?.paginator?.total || 0) - dismissedRideRequestSet.size) +
    visibleBookingsFeed.length +
    visibleChatNotifications.length +
    visibleJoiningFeed.length +
    visibleTicketFeed.length;

  const currentNotificationCount =
    notificationTab === 'ride_requests'
      ? visibleRideRequestResults.length
      : notificationTab === 'bookings'
        ? pagedBookings.results.length
        : notificationTab === 'joining'
          ? visibleJoiningFeed.length
          : notificationTab === 'tickets'
            ? visibleTicketFeed.length
            : visibleChatNotifications.length;

  useEffect(() => {
    const handleDocumentClick = (event) => {
      if (!userMenuRef.current?.contains(event.target)) {
        setIsUserMenuOpen(false);
      }

      if (!notificationsMenuRef.current?.contains(event.target)) {
        setIsNotificationsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleDocumentClick);
    return () => {
      document.removeEventListener('mousedown', handleDocumentClick);
    };
  }, []);

  useEffect(() => {
    setIsSearchOpen(false);
    setSearchTerm('');
    setIsNotificationsOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const { token } = syncAdminSessionBridge();

    if (!token) {
      setChatUnreadCount(0);
      return undefined;
    }

    let active = true;

    const syncUnreadChats = async () => {
      try {
        const response = await getSupportConversations(token);
        const conversations = response?.data?.conversations || [];
        const unreadTotal = conversations.reduce(
          (sum, conversation) => sum + Math.max(0, Number(conversation?.unreadCount || 0)),
          0,
        );

        if (!active) {
          return;
        }

        if (isAdminChatRoute) {
          const unreadConversationKeys = conversations
            .filter((conversation) => Number(conversation?.unreadCount || 0) > 0)
            .map((conversation) => conversation.conversationKey)
            .filter(Boolean);

          if (unreadConversationKeys.length > 0) {
            await Promise.all(
              unreadConversationKeys.map((conversationKey) => markSupportMessagesRead(conversationKey, token)),
            );
          }

          if (!active) {
            return;
          }

          setChatNotifications([]);
          setChatUnreadCount(0);
          return;
        }

        setChatUnreadCount(unreadTotal);
      } catch (error) {
        if (!active) {
          return;
        }

        console.error('Failed to sync admin chat unread count:', error);
      }
    };

    syncUnreadChats();

    return () => {
      active = false;
    };
  }, [isAdminChatRoute]);

  useEffect(() => {
    if (!isNotificationsOpen) return undefined;

    let isMounted = true;

    const fetchNotifications = async () => {
      setNotificationsLoading(true);

      try {
        if (notificationTab === 'ride_requests') {
          const response = await adminService.getRideRequests({
            page: rideRequestPage,
            limit: NOTIFICATION_PAGE_SIZE,
            tab: 'all',
            search: '',
          });

          if (!isMounted) return;

          setRideRequestFeed({
            results: response?.data?.results || response?.results || [],
            paginator: response?.data?.paginator || response?.paginator || { current_page: 1, last_page: 1, total: 0 },
          });
          return;
        }

        if (notificationTab === 'chats') {
          return;
        }

        // The "Bookings" feed came from the fleet-owner module, which this
        // district does not run. Nothing else populates it.
        if (!isMounted) return;

        setBookingsFeed([]);
      } catch (error) {
        console.error('Failed to load admin notifications:', error);

        if (!isMounted) return;

        if (notificationTab === 'ride_requests') {
          setRideRequestFeed({
            results: [],
            paginator: { current_page: 1, last_page: 1, total: 0 },
          });
        } else if (notificationTab === 'bookings') {
          setBookingsFeed([]);
        }
      } finally {
        if (isMounted) {
          setNotificationsLoading(false);
        }
      }
    };

    fetchNotifications();

    return () => {
      isMounted = false;
    };
  }, [bookingPage, isNotificationsOpen, notificationTab, rideRequestPage]);

  useEffect(() => {
    const canSeeDrivers = hasAdminPermission(adminProfile, 'drivers.view');
    const canSeeSupport = hasAdminPermission(adminProfile, 'support.view');
    let active = true;

    const pollAdminFeeds = async () => {
      if (!syncAdminSessionBridge().token) return;
      const [driversRes, ticketsRes] = await Promise.all([
        canSeeDrivers
          ? adminService.getDrivers(1, 20, { approve: false }).catch(() => null)
          : Promise.resolve(null),
        canSeeSupport
          ? adminSupportService.listTickets({ status: 'open', page: 1, limit: 20 }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (!active) return;
      if (driversRes) {
        const drivers = driversRes?.data?.results || [];
        setJoiningFeed(
          drivers
            .filter((d) => String(d?.onboarding_role || '').toLowerCase() !== 'owner')
            .map((d) => ({
              id: String(d._id || d.id || ''),
              name: d.name || 'New driver',
              phone: d.phone || d.mobile || '',
              vehicle: d.vehicle_type_name || d.transport_type || d.register_for || '',
              createdAt: d.createdAt || d.created_at,
            }))
            .filter((d) => d.id),
        );
      }
      if (ticketsRes) {
        setTicketFeed((ticketsRes?.data?.results || []).map((t) => ({
          id: t.id,
          ticketCode: t.ticketCode,
          title: t.title,
          requesterName: t.requesterName,
          userType: t.userType,
          message: t.messages?.[t.messages.length - 1]?.message || '',
          createdAt: t.lastMessageAt || t.createdAt,
        })));
      }
    };

    pollAdminFeeds();
    const timer = window.setInterval(pollAdminFeeds, 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [adminProfile]);

  useEffect(() => {
    if (!isSearchOpen) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsSearchOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isSearchOpen]);

  useEffect(() => {
    const { token } = syncAdminSessionBridge();
    if (!token && !window.location.pathname.includes('/admin/login')) {
      navigate('/admin/login');
      return undefined;
    }

    if (!token) return undefined;

    socketService.connect({ role: 'admin', token });

    socketService.on('new_sos', (data) => {
      console.log('SOS ALERT RECEIVED:', data);
      alert(`SOS ALERT: Driver ${data.driver_name} is in trouble!`);
    });

    socketService.on('new_driver_registration', (data) => {
      console.log('New driver registration:', data);
    });

    const handleSupportChatNotification = (payload = {}) => {
      const senderRole = String(payload.senderRole || payload.sender?.role || '').toLowerCase();
      const receiverRole = String(payload.receiverRole || payload.receiver?.role || '').toLowerCase();
      const messageBody = String(payload.message || payload.body || '').trim();

      if (!messageBody || senderRole === 'admin' || receiverRole !== 'admin') {
        return;
      }

      if (isAdminChatRoute) {
        if (payload.conversationKey) {
          markSupportMessagesRead(payload.conversationKey, token).catch((error) => {
            console.error('Failed to mark live admin chat message as read:', error);
          });
        }

        setChatNotifications([]);
        setChatUnreadCount(0);
        return;
      }

      const senderName =
        String(payload.sender?.name || '').trim() ||
        (senderRole === 'driver' ? 'Driver' : senderRole === 'user' ? 'User' : 'Support contact');

      const nextItem = {
        id: `support-chat:${payload.id || payload._id || payload.conversationKey || `${Date.now()}-${messageBody}`}`,
        title: `${senderName} sent a new chat`,
        body: messageBody,
        senderRole: senderRole || 'user',
        createdAt: payload.createdAt || new Date().toISOString(),
      };

      let wasAdded = false;

      setChatNotifications((current) => {
        const next = dedupeAdminChatNotifications([nextItem, ...current]).slice(0, 25);
        wasAdded = next.some((item) => item.id === nextItem.id) && !current.some((item) => item.id === nextItem.id);
        return next;
      });

      if (wasAdded) {
        setChatUnreadCount((current) => current + 1);
        toast(nextItem.body, {
          duration: 4500,
          className: 'font-bold text-[13px] rounded-2xl shadow-xl border border-sky-50 bg-white',
        });
      }
    };

    socketService.on('chat:message', handleSupportChatNotification);

    return () => {
      socketService.off('new_sos');
      socketService.off('new_driver_registration');
      socketService.off('chat:message', handleSupportChatNotification);
    };
  }, [isAdminChatRoute, navigate]);

  const handleLogout = () => {
    socketService.disconnect();
    clearUnifiedAdminSession();
    setIsUserMenuOpen(false);
    navigate('/admin/login');
  };

  return (
    <div className="flex h-screen overflow-hidden bg-neutral-50 font-sans text-neutral-900">
      <style>{RAIL_SCROLLBAR_CSS}</style>
      <aside
        className={cn(
          railClass(isCollapsed),
          isSidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
      >
        <div className="flex h-full flex-col">
          <div className={railHeaderClass}>
            <AdminSidebarBrand moduleLabel="Taxi admin" isCollapsed={isCollapsed}>
              <RailCollapseButton isCollapsed={isCollapsed} onClick={() => setCollapsed((current) => !current)} />
            </AdminSidebarBrand>

            <AdminModuleSwitcher isCollapsed={isCollapsed} />

            {!isCollapsed && (
              <div className="relative">
                <Search className={railSearchIconClass} strokeWidth={1.5} />
                <input
                  type="text"
                  placeholder="Search menu"
                  aria-label="Search menu"
                  value={sidebarSearchQuery}
                  onChange={(event) => setSidebarSearchQuery(event.target.value)}
                  className={railSearchInputClass(Boolean(sidebarSearchQuery))}
                />
                {sidebarSearchQuery && (
                  <button type="button" onClick={() => setSidebarSearchQuery('')} className={railSearchClearClass} aria-label="Clear search">
                    <X size={14} strokeWidth={1.5} />
                  </button>
                )}
              </div>
            )}
          </div>

          <nav className={cn(railNavClass, "space-y-6")}>
            {visibleSidebarSections.length === 0 && sidebarSearchQuery.trim() ? (
              <div className="px-3 py-8">
                <p className="text-sm text-neutral-300">{railEmptyState.title}</p>
                <p className="mt-1 text-xs text-neutral-500">{railEmptyState.hint}</p>
              </div>
            ) : (
              visibleSidebarSections.map((section) => (
              <div key={section.title} className="space-y-0.5">
                {!isCollapsed && (
                  <p className={navSectionLabelClass}>{section.title}</p>
                )}
                {section.items.map((item) =>
                  item.subItems ? (
                    <SidebarGroup
                      key={item.label}
                      {...item}
                      forceOpen={Boolean(sidebarSearchQuery.trim())}
                      isCollapsed={isCollapsed}
                      pathname={location.pathname}
                      groupKey={`${section.title}:${item.label}`}
                      expandedGroups={expandedSidebarGroups}
                      setExpandedGroups={setExpandedSidebarGroups}
                      sidebarTextColor={sidebarTextColor}
                      unreadCountsByPath={unreadCountsByPath}
                    />
                  ) : (
                    <SidebarItem
                      key={item.path}
                      {...item}
                      isCollapsed={isCollapsed}
                      sidebarTextColor={sidebarTextColor}
                      unreadCount={getSidebarItemCount(item, unreadCountsByPath)}
                    />
                  )
                )}
              </div>
              ))
            )}
          </nav>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-neutral-50">
        <header className="sticky top-0 z-40 flex h-14 items-center justify-between border-b border-neutral-900/[0.08] bg-white px-6">
          <div className="flex items-center gap-3">
            <h2 className="text-[15px] font-medium text-neutral-900">{pageTitle}</h2>
          </div>

          <div className="flex items-center gap-3">

            <div className="mr-1 flex items-center gap-1 border-r border-gray-100 pr-4 leading-none">
              <button
                type="button"
                onClick={() => setIsSearchOpen((current) => !current)}
                className="rounded-lg p-2 text-neutral-400 transition-colors hover:bg-neutral-50 hover:text-neutral-900"
              >
                <Search size={18} />
              </button>

              <div ref={notificationsMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setIsNotificationsOpen((current) => !current)}
                  className="relative rounded-lg p-2 text-neutral-400 transition-colors hover:bg-neutral-50 hover:text-neutral-900"
                >
                  <Bell size={18} />
                  {totalNotificationItems > 0 ? (
                    <span className="absolute right-1.5 top-1.5 inline-flex h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-white" />
                  ) : null}
                </button>

                <div
                  className={`absolute right-0 top-full z-50 mt-2 w-[360px] overflow-hidden rounded-[24px] border border-slate-100 bg-white shadow-[0_8px_24px_rgba(0,0,0,0.08)] transition-colors ${
                    isNotificationsOpen ? 'pointer-events-auto translate-y-0 opacity-100' : 'pointer-events-none -translate-y-1 opacity-0'
                  }`}
                >
                  <div className="border-b border-slate-100 px-4 py-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-extrabold text-slate-900">Notifications</p>
                        <p className="mt-1 text-xs font-medium text-slate-500">
                          Ride requests, new drivers, support tickets and chats
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {currentNotificationCount > 0 ? (
                          <button
                            type="button"
                            onClick={dismissCurrentNotifications}
                            className="rounded-full border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-500 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          >
                            Clear
                          </button>
                        ) : null}
                        <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700">
                          {totalNotificationItems}
                        </span>
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-4 gap-1 rounded-2xl bg-slate-50 p-1">
                      <button
                        type="button"
                        onClick={() => {
                          setNotificationTab('ride_requests');
                          setRideRequestPage(1);
                        }}
                        className={`rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
                          notificationTab === 'ride_requests'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-500 hover:text-slate-900'
                        }`}
                      >
                        Rides
                      </button>
                      {[
                        ['joining', 'Joining', visibleJoiningFeed.length],
                        ['tickets', 'Tickets', visibleTicketFeed.length],
                      ].map(([key, label, count]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setNotificationTab(key)}
                          className={`rounded-xl px-2 py-2 text-xs font-medium transition-colors ${
                            notificationTab === key
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-500 hover:text-slate-900'
                          }`}
                        >
                          {label}{count > 0 ? ` (${count})` : ''}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          setNotificationTab('chats');
                        }}
                        className={`rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
                          notificationTab === 'chats'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-500 hover:text-slate-900'
                        }`}
                      >
                        Chats
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[420px] overflow-y-auto p-3">
                    {notificationsLoading ? (
                      <div className="flex items-center justify-center px-4 py-12 text-sm font-medium text-slate-500">
                        Loading notifications...
                      </div>
                    ) : notificationTab === 'ride_requests' ? (
                      visibleRideRequestResults.length === 0 ? (
                        <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-8 text-center">
                          <p className="text-sm font-medium text-slate-900">No ride requests found</p>
                          <p className="mt-1 text-xs font-medium text-slate-500">New ride requests will show up here.</p>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {visibleRideRequestResults.map((item) => (
                            <button
                              key={item.id || item.requestId}
                              type="button"
                              onClick={() => {
                                navigate('/taxi/admin/trips');
                                setIsNotificationsOpen(false);
                              }}
                              className="relative w-full rounded-2xl border border-slate-100 bg-white px-4 py-3 text-left transition-colors hover:border-indigo-200 hover:bg-indigo-50/40"
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-medium text-slate-900">
                                    {item.requestId} · {item.userName}
                                  </p>
                                  <p className="mt-1 truncate text-xs font-medium text-slate-500">
                                    Pickup: {formatAdminNotificationLocation(item.pickupLabel, 'Pickup location set')}
                                  </p>
                                </div>
                                <span className="shrink-0 rounded-full bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700">
                                  {item.tripStatus || 'Upcoming'}
                                </span>
                              </div>
                            <div className="mt-2 flex items-center justify-between gap-3 text-xs font-medium text-slate-400">
                              <span>
                                Destination: {formatAdminNotificationLocation(item.dropLabel, 'Destination set')}
                              </span>
                              <span>{formatRelativeAdminTime(item.date)}</span>
                            </div>
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                dismissNotification('ride_requests', item);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  dismissNotification('ride_requests', item);
                                }
                              }}
                              className="absolute right-3 top-3 inline-flex rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                              aria-label="Delete notification"
                            >
                              <Trash2 size={14} />
                            </span>
                          </button>
                          ))}
                        </div>
                      )
                    ) : notificationTab === 'joining' || notificationTab === 'tickets' ? (
                      (notificationTab === 'joining' ? visibleJoiningFeed : visibleTicketFeed).length === 0 ? (
                        <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-8 text-center">
                          <p className="text-sm font-medium text-slate-900">
                            {notificationTab === 'joining' ? 'No drivers waiting for approval' : 'No open support tickets'}
                          </p>
                          <p className="mt-1 text-xs font-medium text-slate-500">
                            {notificationTab === 'joining'
                              ? 'New driver registrations will show up here.'
                              : 'Tickets raised by riders and drivers will show up here.'}
                          </p>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {(notificationTab === 'joining' ? visibleJoiningFeed : visibleTicketFeed).map((item) => {
                            const isJoining = notificationTab === 'joining';
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => {
                                  navigate(isJoining ? `/taxi/admin/drivers/${item.id}` : '/taxi/admin/support/tickets');
                                  setIsNotificationsOpen(false);
                                }}
                                className="relative w-full rounded-2xl border border-slate-100 bg-white px-4 py-3 pr-10 text-left transition-colors hover:border-indigo-200 hover:bg-indigo-50/40"
                              >
                                <p className="truncate text-sm font-medium text-slate-900">
                                  {isJoining ? `${item.name} registered` : `${item.ticketCode} · ${item.title}`}
                                </p>
                                <p className="mt-1 truncate text-xs font-medium text-slate-500">
                                  {isJoining
                                    ? [item.phone, item.vehicle].filter(Boolean).join(' · ') || 'Waiting for approval'
                                    : `${item.requesterName || 'Unknown'} (${item.userType}) · ${item.message}`}
                                </p>
                                <div className="mt-2 flex items-center justify-end text-xs font-medium text-slate-400">
                                  <span>{formatRelativeAdminTime(item.createdAt)}</span>
                                </div>
                                <span
                                  role="button"
                                  tabIndex={0}
                                  onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    dismissNotification(notificationTab, item);
                                  }}
                                  className="absolute right-3 top-3 inline-flex rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                                  aria-label="Delete notification"
                                >
                                  <Trash2 size={14} />
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )
                    ) : notificationTab === 'bookings' ? pagedBookings.results.length === 0 ? (
                      <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-8 text-center">
                        <p className="text-sm font-medium text-slate-900">No bookings found</p>
                        <p className="mt-1 text-xs font-medium text-slate-500">Recent bookings will show up here.</p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {pagedBookings.results.map((item) => (
                          <button
                            key={item._id || item.id || item.booking_reference}
                            type="button"
                            onClick={() => setIsNotificationsOpen(false)}
                            className="relative w-full rounded-2xl border border-slate-100 bg-white px-4 py-3 text-left transition-colors hover:border-indigo-200 hover:bg-indigo-50/40"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-slate-900">
                                  {item.booking_reference || 'Booking'} · {item.customer_name || 'Customer'}
                                </p>
                                <p className="mt-1 truncate text-xs font-medium text-slate-500">
                                  {item.pickup_location || 'Pickup'} to {item.dropoff_location || 'Drop'}
                                </p>
                              </div>
                              <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700">
                                {item.booking_status || 'Pending'}
                              </span>
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-3 text-xs font-medium text-slate-400">
                              <span>{item.owner_id?.name || item.owner_id?.company_name || 'Owner booking'}</span>
                              <span>{formatRelativeAdminTime(item.trip_date || item.createdAt)}</span>
                            </div>
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                dismissNotification('bookings', item);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  dismissNotification('bookings', item);
                                }
                              }}
                              className="absolute right-3 top-3 inline-flex rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                              aria-label="Delete notification"
                            >
                              <Trash2 size={14} />
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : visibleChatNotifications.length === 0 ? (
                      <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-8 text-center">
                        <p className="text-sm font-medium text-slate-900">No new chats found</p>
                        <p className="mt-1 text-xs font-medium text-slate-500">New user and driver support messages will show up here.</p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {visibleChatNotifications.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              navigate('/taxi/admin/chat');
                              setChatNotifications([]);
                              setIsNotificationsOpen(false);
                            }}
                            className="relative w-full rounded-2xl border border-slate-100 bg-white px-4 py-3 text-left transition-colors hover:border-indigo-200 hover:bg-indigo-50/40"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-slate-900">{item.title}</p>
                                <p className="mt-1 truncate text-xs font-medium text-slate-500">{item.body}</p>
                              </div>
                              <span className="shrink-0 rounded-full bg-sky-50 px-2 py-1 text-xs font-medium text-sky-700">
                                {item.senderRole}
                              </span>
                            </div>
                            <div className="mt-2 flex items-center justify-end text-xs font-medium text-slate-400">
                              <span>{formatRelativeAdminTime(item.createdAt)}</span>
                            </div>
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                dismissNotification('chats', item);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  dismissNotification('chats', item);
                                }
                              }}
                              className="absolute right-3 top-3 inline-flex rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                              aria-label="Delete notification"
                            >
                              <Trash2 size={14} />
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-3">
                    <button
                      type="button"
                      disabled={(activeNotificationMeta?.current_page || 1) <= 1}
                      onClick={() => {
                        if (notificationTab === 'ride_requests') {
                          setRideRequestPage((current) => Math.max(1, current - 1));
                        } else {
                          setBookingPage((current) => Math.max(1, current - 1));
                        }
                      }}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Previous
                    </button>

                    <span className="text-xs font-medium text-slate-400">
                      Page {activeNotificationMeta?.current_page || 1} of {activeNotificationMeta?.last_page || 1}
                    </span>

                    <button
                      type="button"
                      disabled={(activeNotificationMeta?.current_page || 1) >= (activeNotificationMeta?.last_page || 1)}
                      onClick={() => {
                        if (notificationTab === 'ride_requests') {
                          setRideRequestPage((current) => current + 1);
                        } else {
                          setBookingPage((current) => current + 1);
                        }
                      }}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div ref={userMenuRef} className="relative">
              <button
                type="button"
                className="group flex cursor-pointer items-center gap-3 rounded-full border border-gray-100 bg-gray-50 px-3 py-1.5 transition-colors hover:bg-gray-100"
                onClick={() => setIsUserMenuOpen((current) => !current)}
              >
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-200 text-slate-500 transition-colors ">
                  <Users size={14} />
                </div>
                <div className="text-left leading-tight">
                  <span className="block text-xs font-medium text-gray-950">
                    {adminProfile?.name || 'Admin'}
                  </span>
                  <span className="block text-xs font-medium text-slate-400">
                    {adminProfile?.admin_type === 'subadmin' ? adminProfile?.role || 'Subadmin' : 'Superadmin'}
                  </span>
                </div>
                <ChevronDown size={14} className="text-gray-300" />
              </button>

              <div
                className={`absolute right-0 top-full z-50 mt-2 w-48 rounded-2xl border border-gray-100 bg-white p-2 shadow-[0_8px_24px_rgba(0,0,0,0.08)] transition-colors ${
                  isUserMenuOpen ? 'pointer-events-auto translate-y-0 opacity-100' : 'pointer-events-none -translate-y-1 opacity-0'
                }`}
              >
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    handleLogout();
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-red-600 transition-colors hover:bg-red-50"
                >
                  <LogOut size={16} />
                  <span className="text-[12px] font-medium">Log out</span>
                </button>
              </div>
            </div>
          </div>
        </header>

        {isSearchOpen && (
          <div
            className="fixed inset-0 z-[70] bg-slate-900/10 backdrop-blur-[1px]"
            onClick={() => setIsSearchOpen(false)}
          >
            <div className="mx-auto mt-20 w-full max-w-2xl px-4">
              <div
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_8px_24px_rgba(0,0,0,0.08)]"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="border-b border-slate-100 px-5 py-4">
                  <div className="flex items-center gap-3 rounded-2xl border border-neutral-200 bg-neutral-50 px-4 py-3">
                    <Search size={18} className="text-neutral-400" />
                    <input
                      autoFocus
                      type="text"
                      value={searchTerm}
                      onChange={(event) => setSearchTerm(event.target.value)}
                      placeholder="Search menu"
                      className="w-full bg-transparent text-sm font-medium text-slate-900 outline-none placeholder:text-slate-400"
                    />
                    <button
                      type="button"
                      onClick={() => setIsSearchOpen(false)}
                      className="rounded-lg px-2 py-1 text-xs font-medium text-slate-400 hover:bg-slate-200/70"
                    >
                      Close
                    </button>
                  </div>
                </div>

                <div className="max-h-[420px] overflow-y-auto p-3">
                  {filteredSearchEntries.length === 0 ? (
                    <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-8 text-center">
                      <p className="text-sm font-medium text-slate-900">No sidebar option found</p>
                      <p className="mt-1 text-xs font-medium text-slate-500">Try searching for drivers, trips, pricing, reports, or settings.</p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredSearchEntries.map((entry) => (
                        <button
                          key={entry.path}
                          type="button"
                          onClick={() => {
                            navigate(entry.path);
                            setIsSearchOpen(false);
                            setSearchTerm('');
                          }}
                          className="flex w-full items-center justify-between gap-4 rounded-2xl border border-slate-100 bg-white px-4 py-3 text-left transition-colors hover:border-neutral-200 hover:bg-neutral-50"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-slate-900">{entry.label}</p>
                            <p className="mt-1 truncate text-xs font-medium text-slate-500">
                              {[...entry.trail, entry.path].join(' • ')}
                            </p>
                          </div>
                          <ChevronRight size={16} className="shrink-0 text-slate-300" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        <main className="no-scrollbar flex-1 overflow-y-auto p-4 scroll-smooth lg:p-8">
          <Suspense fallback={null}>
            {blockedAdminFeature ? (
              <div className="mx-auto mt-16 max-w-md rounded-xl border border-slate-200 bg-white p-8 text-center">
                <h3 className="text-base font-semibold text-slate-800">This section is switched off</h3>
                <p className="mt-2 text-sm text-slate-500">It belongs to a taxi flow that is not available on this platform.</p>
                <button type="button" onClick={() => navigate('/taxi/admin/dashboard')} className="mt-5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">
                  Back to dashboard
                </button>
              </div>
            ) : (
              <Outlet />
            )}
          </Suspense>
        </main>
      </div>
    </div>
  );
};

export default AdminLayout;
