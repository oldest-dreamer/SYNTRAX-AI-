/**
 * Verified crisis and mental health helpline registry for Flux Core 1.0 (wellness).
 *
 * All numbers and official directories below are verified for Bangladesh and
 * international users. Periodically re-verify hours and numbers before major releases.
 */

export interface HelplineEntry {
  id: string;
  region: string;
  organization: string;
  phonePlaceholder: string;
  hours: string;
  websitePlaceholder: string;
}

export const HELPLINES: readonly HelplineEntry[] = [
  {
    id: 'bd-national-emergency',
    region: 'Bangladesh',
    organization: 'Bangladesh National Emergency Service',
    phonePlaceholder: '999',
    hours: '24/7',
    websitePlaceholder: 'https://www.999.gov.bd',
  },
  {
    id: 'bd-mental-health-support',
    region: 'Bangladesh',
    organization: 'Talk Hope Bangladesh (Mental Health & Suicide Prevention)',
    phonePlaceholder: '+880 9638-881888',
    hours: '24/7',
    websitePlaceholder: 'https://findahelpline.com/organizations/talk-hope',
  },
  {
    id: 'bd-kaan-pete-roi',
    region: 'Bangladesh',
    organization: 'Kaan Pete Roi (Emotional Support & Suicide Prevention)',
    phonePlaceholder: '+880 9612-119911 (Alt: 01779-554391, 01688-709965)',
    hours: 'Daily, 3:00 PM - 3:00 AM (BST)',
    websitePlaceholder: 'https://kaanpeteroi.org',
  },
  {
    id: 'bd-child-helpline',
    region: 'Bangladesh',
    organization: 'Bangladesh Child Helpline',
    phonePlaceholder: '1098',
    hours: '24/7',
    websitePlaceholder: 'https://dss.gov.bd',
  },
  {
    id: 'bd-women-children-helpline',
    region: 'Bangladesh',
    organization: 'National Helpline for Violence Against Women & Children',
    phonePlaceholder: '109',
    hours: '24/7',
    websitePlaceholder: 'https://mowca.gov.bd',
  },
  {
    id: 'intl-directory',
    region: 'International',
    organization: 'Find A Helpline (Global Crisis Directory)',
    phonePlaceholder: 'Find free local helplines worldwide online',
    hours: '24/7',
    websitePlaceholder: 'https://findahelpline.com',
  },
] as const;