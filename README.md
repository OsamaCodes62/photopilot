<p align="center"><img src="images/banner.webp" alt="PhotoPilot" width="720"></p>

# PhotoPilot

**Portfolio project by [Osama Ehsaan](https://github.com/OsamaCodes62), 2026.** An AI photo editor for Android. You pick a photo, describe the change you want, and the app returns the edited picture.

I released it on Google Play in 2026, and it is now unpublished. This repository holds the source code of the last version I worked on.

| Home | Describe a change | Adjust by hand |
| --- | --- | --- |
| <img src="images/home.jpg" alt="Home screen with a New photo button" width="240"> | <img src="images/editor.jpg" alt="Editor with a text box and edit suggestions" width="240"> | <img src="images/adjust.jpg" alt="Brightness, crop, rotate and flip controls" width="240"> |

These screens are from a development build. The people in the sample photo are blurred.

## How it works

```mermaid
flowchart LR
    App["Mobile app<br/>React Native, Expo"] -->|photo and request| API["API<br/>FastAPI"]
    API -->|edit request| AI["Gemini"]
    API <-->|accounts, credits, edits| DB[("Supabase Postgres")]
    API <-->|private images| R2[("Cloudflare R2")]
    R2 -->|short-lived links| App
```

## Engineering highlights

- **Protected AI spending.** Rate limits and a hard daily ceiling cap what all users together can cost.
- **Real devices only.** The production API checks Google Play Integrity before it accepts requests.
- **Fair credits.** Users get edits from subscriptions and rewarded ads. Ad rewards are verified on the server.
- **Model routing.** A router ranks the available image models by task, quality and resolution. It skips any model that can't produce the requested size.
- **Private photos.** Images stay in private storage and are opened with links that expire.
- **Safe releases.** Tests, type checks and linting run in CI. A failed database migration stops the deployment.

## Technology

| Area | Tools |
| --- | --- |
| Mobile app | React Native, Expo, TypeScript, Skia |
| API | Python, FastAPI, SQLAlchemy, Alembic |
| Data and files | Supabase (Postgres, Auth), Cloudflare R2, MongoDB |
| AI | Gemini |
| Payments and ads | RevenueCat, AdMob |
| Hosting | Railway, Google Cloud Run, Cloud Build |

## What's in this repository

| Folder | Contents |
| --- | --- |
| `mobile/` | The Android and iOS app |
| `backend/` | The API, database migrations and tests |
| `supabase/` | Database and email template setup |

Account IDs, server addresses and API keys are replaced with placeholders, so the app won't connect to anything until you add your own. Template photos and demo videos are plain placeholders too. Some code comments mention planning documents that aren't published here.

## Credits

The mobile app builds on the [PhotoLab](https://github.com/thedhruvhegde/photolab) editing engine by its original author, used under the [MIT License](mobile/LICENSE). The API, AI editing, accounts, credits and deployment are my own work.
