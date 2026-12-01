"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import local from "./skills.module.css";

const subpages = [
  {
    href: "/admin/settings/skills",
    label: "Installed Skills",
    matches: (pathname: string) =>
      pathname === "/admin/settings/skills" ||
      pathname === "/admin/settings/skills/installed",
  },
  {
    href: "/admin/settings/skills/install",
    label: "Install Skills",
    matches: (pathname: string) => pathname === "/admin/settings/skills/install",
  },
] as const;

export default function SkillsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  return (
    <div className={local.layout}>
      <nav aria-label="Skills subpages" className={local.subnav}>
        {subpages.map((item) => {
          const active = item.matches(pathname);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`${local.subnavLink} ${active ? local.subnavLinkActive : ""}`}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
      {children}
    </div>
  );
}
