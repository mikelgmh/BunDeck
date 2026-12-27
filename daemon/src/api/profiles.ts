/** Routes `/api/v1/profiles*` — profile CRUD. */
import { v4 as uuidv4 } from 'uuid';
import { jsonResponse, dataTooLarge, MAX_PAGE_PROFILE_DATA_BYTES } from './http-helpers';
import type { ApiHandler } from './types';

export const handleProfiles: ApiHandler = async (_req, { url, method, path, db, services }) => {
  void url;
  if (path === '/api/v1/profiles') {
    if (method === 'GET') {
      const profiles = db.getProfiles();
      return jsonResponse(profiles);
    }

    if (method === 'POST') {
      const body = await _req.json();
      if (dataTooLarge(body.data)) {
        return jsonResponse(
          { error: `profile data exceeds ${MAX_PAGE_PROFILE_DATA_BYTES} bytes (possible corrupted payload)` },
          413
        );
      }
      const profile = {
        id: uuidv4(),
        name: body.name,
        data: body.data || {},
      };

      const createdProfile = db.createProfile(profile);
      // If the user recreates a seed profile (`default`/`work`/`gaming`),
      // its deletion veto is lifted.
      if (['default', 'work', 'gaming'].includes(String(body.name ?? '').toLowerCase())) {
        db.deleteSetting(`${String(body.name).toLowerCase()}.dismissed`);
      }
      services.wsManager.broadcastProfileUpdate(profile.id, createdProfile);

      return jsonResponse(createdProfile, 201);
    }
  }

  if (path.startsWith('/api/v1/profiles/')) {
    const profileId = path.split('/')[4];

    if (method === 'GET') {
      const profile = db.getProfile(profileId);
      if (!profile) {
        return jsonResponse({ error: 'Profile not found' }, 404);
      }
      return jsonResponse(profile);
    }

    if (method === 'PUT') {
      const body = await _req.json();
      if (dataTooLarge(body.data)) {
        return jsonResponse(
          { error: `profile data exceeds ${MAX_PAGE_PROFILE_DATA_BYTES} bytes (possible corrupted payload)` },
          413
        );
      }
      db.updateProfile(profileId, body);
      // Renaming to a seed profile manages it again (lifts the veto).
      if (['default', 'work', 'gaming'].includes(String((body as any)?.name ?? '').toLowerCase())) {
        db.deleteSetting(`${String((body as any).name).toLowerCase()}.dismissed`);
      }

      const updatedProfile = db.getProfile(profileId);
      services.wsManager.broadcastProfileUpdate(profileId, updatedProfile);

      return jsonResponse(updatedProfile);
    }

    if (method === 'DELETE') {
      // Seed profiles CAN be deleted: the veto is marked so they are not
      // recreated on startup only (the user's decision is respected).
      const existing = db.getProfile(profileId);
      const data = (existing as any)?.data;
      const parsed = typeof data === 'string' ? (() => { try { return JSON.parse(data); } catch { return {}; } })() : (data ?? {});
      const seedName = ['default', 'work', 'gaming'].includes(String(existing?.name ?? '').toLowerCase())
        ? String(existing!.name).toLowerCase()
        : null;
      if (profileId === 'default' || profileId === 'work' || profileId === 'gaming' || seedName || (parsed as any)?.isDefault) {
        db.setSetting(`${seedName ?? profileId}.dismissed`, '1');
      }
      db.deleteProfile(profileId);
      // With topic 'profiles': subscribed clients receive it and reload;
      // without a topic it reached everyone but the frontend ignored it (no handler).
      services.wsManager.broadcast('profile.deleted', { profileId }, 'profiles');
      return jsonResponse({ success: true });
    }
  }

  return null;
};
