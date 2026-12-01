import type { IconName } from '../../components/Icons'

export type NavigationLink = [slug: string, label: string, icon: IconName, tab?: 'notifications']
const accountNavigation = { title: 'Your account', links: [
  ['profile', 'Profile', 'user'],
  ['settings', 'Settings', 'settings'],
  ['settings', 'Notification preferences', 'bell', 'notifications'],
  ['help-center', 'Help & about AIMS', 'help'],
] satisfies NavigationLink[] }
export const navigation: { title: string; links: NavigationLink[] }[] = [
  { title: 'Your internship', links: [
    ['dashboard', 'Dashboard', 'grid'],
    ['applications', 'Applications', 'briefcase'],
    ['documents', 'Documents', 'file'],
    ['attendance', 'Attendance', 'clock'],
    ['journals', 'Journals', 'book'],
  ] },
  accountNavigation,
]
