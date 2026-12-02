# CATOUR Admin Dashboard

CATOUR Admin is the administration dashboard for managing destinations, tour guides, schedules, tourist sessions, monitoring, support tickets, reports, feedback, and administrative accounts.

## Roles

- **Admin**: manage operational data and monitor tours.
- **Super Admin**: manage privileged administrative accounts and system-level records.

## Technology

- Angular 20
- Ionic Angular 8
- TypeScript
- Firebase Authentication, Firestore, and Storage
- Chart.js
- Google Maps Places integration

## Requirements

- Node.js 20 or newer
- npm
- Angular CLI
- Firebase project access
- Google Maps browser API key

## Setup

```bash
npm install
npm start
```

The development site is normally available through Angular's local development server. Firebase configuration is currently maintained in:

- `src/environments/environment.ts`
- `src/environments/environment.prod.ts`

For a client handoff, replace these values with the target Firebase project configuration and restrict the browser API keys in Google Cloud Console.

## Available Scripts

```bash
npm start
npm run build
npm test
npm run lint
```

## Production Build

```bash
npm run build
```

The generated browser application is written to `www/` and can be hosted with Firebase Hosting or another static web host.

## Firebase Hosting

```bash
firebase deploy --only hosting
```

Before deployment, confirm that `firebase.json`, `firestore.rules`, `firestore.indexes.json`, and storage rules reference the intended project and environment.

## Administrative Areas

- Dashboard and analytics
- Destination management
- Tour guide management and assignments
- Tour session schedules and live monitoring
- Tourist and administrative account management
- Feedback and rating review
- Support tickets and reports

## Project Handoff Checklist

1. Configure the target Firebase project.
2. Create the initial admin and super-admin records.
3. Restrict API keys to expected domains and services.
4. Verify authentication, Firestore rules, Storage rules, and indexes.
5. Run the production build.
6. Test every admin workflow in the target environment.
