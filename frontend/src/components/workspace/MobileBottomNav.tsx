'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LayoutDashboard, MessageSquare, FolderKanban, Menu } from 'lucide-react';
import { useWorkspace } from './WorkspaceContext';

export const MobileBottomNav: React.FC = () => {
  const pathname = usePathname();
  const { mobileSidebarOpen, setMobileSidebarOpen, isMobileConversationThread, badges } = useWorkspace();

  if (pathname?.startsWith('/app/conversations') && isMobileConversationThread) {
    return null;
  }

  const items = [
    { name: 'Accueil', href: '/app', icon: LayoutDashboard, exact: true },
    { name: 'Messages', href: '/app/conversations', icon: MessageSquare },
    { name: 'Dossiers', href: '/app/tickets', icon: FolderKanban },
  ];

  const isActive = (item: (typeof items)[number]) => {
    if (item.exact) return pathname === item.href;
    return pathname === item.href || pathname?.startsWith(item.href + '/');
  };

  return (
    <nav
      aria-label="Navigation mobile rapide"
      className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/82 backdrop-blur-xl saturate-180 border-t border-[#0D1B3D]/8 shadow-[0_-8px_24px_-12px_rgba(13,27,61,0.12)] flex items-center justify-around px-2 select-none touch-manipulation"
      style={{ paddingBottom: 'max(0.35rem, env(safe-area-inset-bottom, 0px))' }}
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = isActive(item) && !mobileSidebarOpen;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={() => setMobileSidebarOpen(false)}
            className={`relative flex flex-col items-center justify-center min-w-[66px] min-h-[50px] pt-1.5 pb-1 rounded-xl transition-all active:scale-95 ${
              active ? 'text-[#0D1B3D]' : 'text-slate-400 hover:text-slate-600'
            }`}
          >
            {active && (
              <span
                aria-hidden="true"
                className="absolute top-0.5 w-6 h-[2.5px] rounded-full bg-[#0D1B3D]"
              />
            )}
            <div className="relative">
              <Icon className="w-5 h-5" />
              {item.href === '/app/conversations' && badges.unreadConversationsCount > 0 && (
                <span className="absolute -top-1 -right-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#0D1B3D] text-white text-[9px] font-bold tabular-nums inline-flex items-center justify-center ring-2 ring-white">
                  {badges.unreadConversationsCount > 99 ? '99+' : badges.unreadConversationsCount}
                </span>
              )}
            </div>
            <span className={`text-[10px] mt-0.5 leading-none ${active ? 'font-bold' : 'font-medium'}`}>
              {item.name}
            </span>
          </Link>
        );
      })}

      <button
        type="button"
        onClick={() => setMobileSidebarOpen(!mobileSidebarOpen)}
        className={`flex flex-col items-center justify-center min-w-[64px] min-h-[48px] pt-1.5 pb-1 rounded-lg transition-colors active:scale-95 cursor-pointer ${
          mobileSidebarOpen ? 'text-[#0D1B3D]' : 'text-slate-400 hover:text-slate-600'
        }`}
        aria-label="Ouvrir tout le menu"
        aria-expanded={mobileSidebarOpen}
      >
        <Menu className="w-5 h-5" />
        <span className={`text-[10px] mt-0.5 leading-none ${mobileSidebarOpen ? 'font-bold' : 'font-medium'}`}>
          Menu
        </span>
      </button>
    </nav>
  );
};

export default MobileBottomNav;
