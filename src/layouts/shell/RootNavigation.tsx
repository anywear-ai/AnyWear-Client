import { LayoutDashboard, ScanLine, Settings, Shirt } from 'lucide-react';
import { NavLink, useLocation } from 'react-router-dom';

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar';
import { useAppMode } from '@/mobile/widthPolicy';
import AccountCluster from './AccountCluster';
import { activeShellRoot, isPhonePresentation, SHELL_ROOTS } from './shellRoutes';

const ROOT_ICONS = {
  '/dashboard': LayoutDashboard,
  '/wardrobe': Shirt,
  '/fitting-room': ScanLine,
  '/settings': Settings,
} as const;

/**
 * The official shadcn `Sidebar`: the desktop column and, through the
 * component's own `Sheet`, the mobile navigation (D14).
 */
export default function RootNavigation() {
  const { pathname } = useLocation();
  const { isMobile, setOpenMobile } = useSidebar();
  const appMode = useAppMode();

  // Two guards: the app-owned width policy and the vendor's own mobile flag.
  // The second prevents the vendored Sheet from mounting during resize lag.
  if (appMode !== 'desktop' || isMobile || isPhonePresentation(pathname, appMode)) return null;
  const active = activeShellRoot(pathname);

  return (
    <Sidebar variant="inset" collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg">
              <span className="truncate font-heading font-semibold">AnyWear</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Primary navigation">
          <SidebarGroup>
            <SidebarGroupLabel>Workspace</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {SHELL_ROOTS.map((root) => {
                  const Icon = ROOT_ICONS[root.to as keyof typeof ROOT_ICONS];
                  const isActive = active?.to === root.to;
                  return (
                    <SidebarMenuItem key={root.to}>
                      <SidebarMenuButton
                        tooltip={root.label}
                        isActive={isActive}
                        render={<NavLink to={root.to} end={root.end} onClick={() => setOpenMobile(false)} />}
                      >
                        {Icon === undefined ? null : <Icon />}
                        <span>{root.label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <AccountCluster />
      </SidebarFooter>
    </Sidebar>
  );
}
