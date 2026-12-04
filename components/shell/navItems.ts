import { routes } from "@/lib/routes";
import {
  AutomationIcon,
  CalendarIcon,
  ChartIcon,
  InvoiceIcon,
  MapIcon,
  ChatIcon,
  MessageIcon,
  RouteIcon,
  PeopleIcon,
  PersonIcon,
  PipelineIcon,
  PriceBookIcon,
  MileageIcon,
  PayIcon,
  WrenchIcon,
  MegaphoneIcon,
  ReceiptIcon,
  ReportIcon,
  SearchIcon,
  TaskIcon,
  type NavIconProps,
} from "./navIcons";

export interface NavItem {
  href: string;
  label: string;
  icon: (props: NavIconProps) => React.JSX.Element;
  /** Shown under the label in the drawer, where there is room to explain. */
  hint?: string;
}

/**
 * The landing screen, so it heads the drawer. Not a bottom tab: the five
 * thumb positions below are unchanged.
 */
export const DASHBOARD: NavItem = {
  href: routes.dashboard,
  label: "Dashboard",
  icon: ChartIcon,
  hint: "Today at a glance",
};

/**
 * The five that earn a permanent thumb position.
 *
 * The test is what you reach for standing on somebody's porch: where am I,
 * what's booked, who owes me, who's warm, who is this. Reports and settings
 * are things you read at the kitchen table, so they live in the drawer.
 */
export const TABS: NavItem[] = [
  {
    href: routes.map,
    label: "Map",
    icon: MapIcon,
    hint: "Every door you've pinned, and where the crew are",
  },
  {
    href: routes.schedule,
    label: "Jobs",
    icon: CalendarIcon,
    hint: "The calendar, and the order you're driving today",
  },
  {
    href: routes.invoices,
    label: "Money",
    icon: InvoiceIcon,
    hint: "Estimates, invoices, and what's still owed",
  },
  {
    href: routes.pipeline,
    label: "Leads",
    icon: PipelineIcon,
    hint: "Who's warm, and what happens to them next",
  },
  {
    href: routes.customers,
    label: "Clients",
    icon: PeopleIcon,
    hint: "Every client, what they have paid, and their history",
  },
];

/** Everything else, reachable from the drawer. */
export const DRAWER_ONLY: NavItem[] = [
  {
    href: routes.tasks,
    label: "Follow-ups",
    icon: TaskIcon,
    hint: "Who to call back and when — reminds you the morning it's due",
  },
  {
    href: routes.knockRoutes,
    label: "Routes",
    icon: RouteIcon,
    hint: "Today's jobs in the best driving order, and doors to knock",
  },
  {
    href: routes.chat,
    label: "Team chat",
    icon: ChatIcon,
    hint: "Talk to the crew inside the app — no texts, no cost",
  },
  {
    href: routes.messages,
    label: "Messages",
    icon: MessageIcon,
    hint: "Texts to and from customers, and who is waiting",
  },
  {
    href: routes.emails,
    label: "Email builder",
    icon: MessageIcon,
    hint: "Commercial emails, drafts, and your connected Gmail",
  },
  {
    href: routes.campaigns,
    label: "Campaigns",
    icon: MegaphoneIcon,
    hint: "Seasonal offers to your own customers, and what came of them",
  },
  {
    href: routes.automations,
    label: "Automations",
    icon: AutomationIcon,
    hint: "What the app does on its own, and the switches for it",
  },
  {
    href: routes.services,
    label: "Services",
    icon: PriceBookIcon,
    hint: "Your prices and wording",
  },
  {
    href: routes.reports,
    label: "Reports",
    icon: ReportIcon,
    hint: "Revenue, doors, conversion, and the tax to set aside",
  },
  {
    href: routes.expenses,
    label: "Expenses",
    icon: ReceiptIcon,
    hint: "Gas, equipment, tools and supplies, with the receipts",
  },
  {
    href: routes.mileage,
    label: "Mileage",
    icon: MileageIcon,
    hint: "Business miles between jobs, at the IRS rate",
  },
  {
    href: routes.equipment,
    label: "Equipment",
    icon: WrenchIcon,
    hint: "Oil changes, blades and the truck's service — what's due",
  },
  {
    href: routes.crewPay,
    label: "Crew pay",
    icon: PayIcon,
    hint: "Hours, pay per pay period, W-9s and 1099s",
  },
  {
    href: routes.search,
    label: "Search",
    icon: SearchIcon,
    hint: "Find anything — a client, an estimate, a job, a price, an old note",
  },
  {
    href: routes.account,
    label: "Account",
    icon: PersonIcon,
    hint: "Your profile and sign out",
  },
];

export const ALL_DESTINATIONS: NavItem[] = [DASHBOARD, ...TABS, ...DRAWER_ONLY];

/** True for the destination itself and anything nested under it. */
export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
