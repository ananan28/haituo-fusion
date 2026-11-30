
const e=require(`../chunks/chunk-DzJ5_V0X.js`),t=require(`../chunks/mini-1CPyQIfq.js`),n=require(`../chunks/log.std-DgdL2tWA.js`),r=require(`../chunks/errors.std-7sZchtic.js`),i=require(`../chunks/Reactions.std-BY1UnPwl.js`);let a=require(`node:path`),o=require(`node:crypto`),s=require(`node:fs`),c=require(`node:assert`);c=e.o(c);let l=require(`node:buffer`),u=require(`node:util`),d=require(`node:worker_threads`),f=require(`node:v8`),p=require(`@signalapp/ringrtc`),m=require(`@signalapp/sqlcipher`);m=e.o(m);var h=e.o(t.Uo());t.do(),t.oo(),n.f(),n.n(),t.oa(),i.mi(),i.fi(),i.ni(),i.Er(),i.br(),i.vr(),i.sn(),i.lt(),i.it(),i.n();const g={fatal(...e){console.error(...e)},error(...e){console.error(...e)},warn(...e){console.warn(...e)},info(...e){console.info(...e)},debug(...e){console.debug(...e)},trace(...e){console.log(...e)},child(){return g}};t.Ba(),t.U(),t.V(),t.R(),i.Sr(),t.Fn(),i.Yr();function _(e){let t=e.prepare(`SELECT json FROM items WHERE id = $id;`).get({id:`uuid_id`});if(!t)return;let{value:n}=JSON.parse(t.json),[r]=i.Xr(String(n).toLowerCase());return r}function v(e,n){let r=e.prepare(`
    SELECT uuid
    FROM
      conversations
    WHERE
      id = $conversationId
    `,{pluck:!0}),a=e.prepare(`
      SELECT uuid, e164, active_at
      FROM
        conversations
      WHERE
        id = $conversationId
    `),o=(e,t)=>{let n=a.get({conversationId:e}),r=a.get({conversationId:t}),i=!!(n?.uuid&&n?.e164),o=!!(r?.uuid&&r?.e164);return!i&&!o?0:i?o?(n?.active_at??0)-(r?.active_at??0):1:-1},s=()=>{let n=[e.prepare(`DELETE FROM senderKeys`).run().changes,e.prepare(`DELETE FROM sessions`).run().changes,e.prepare(`DELETE FROM signedPreKeys`).run().changes,e.prepare(`DELETE FROM preKeys`).run().changes].reduce((e,t)=>e+t);return t.zn(e,`items`,`identityKey`),t.zn(e,`items`,`registrationId`),n},c=n=>{let r=t.kn(e,`items`,`identityKey`),i=t.kn(e,`items`,`registrationId`);r&&t.Dn(e,`items`,{id:`identityKeyMap`,value:{[n]:r.value}}),i&&t.Dn(e,`items`,{id:`registrationIdMap`,value:{[n]:i.value}}),e.exec(`
      DELETE FROM items WHERE id = 'identityKey' OR id = 'registrationId';
      `)},l=t=>{for(let n of[`signedPreKeys`,`preKeys`])e.prepare(`
        UPDATE ${n}
        SET
          id = $ourUuid || ':' || id,
          json = json_set(
            json,
            '$.id',
            $ourUuid || ':' || json_extract(json, '$.id'),
            '$.keyId',
            json_extract(json, '$.id'),
            '$.ourUuid',
            $ourUuid
          )
        `).run({ourUuid:t})},u=t=>{let a=e.prepare(`SELECT id, senderId, lastUpdatedDate FROM senderKeys`).all();n.info(`Updating ${a.length} sender keys`);let s=e.prepare(`
      UPDATE senderKeys
      SET
        id = $newId,
        senderId = $newSenderId
      WHERE
        id = $id
      `),c=e.prepare(`DELETE FROM senderKeys WHERE id = $id`),l=new Map,u=0,d=0,f=0;for(let{id:e,senderId:n,lastUpdatedDate:p}of a){let[a]=i.Xr(n),m=r.get({conversationId:a});if(!m){d+=1,c.run({id:e});continue}let h=`${t}:${e.replace(a,m)}`,g=l.get(h);if(g?f+=1:u+=1,g&&(p<g.lastUpdatedDate||o(a,g.conversationId)<0)){c.run({id:e});continue}else g&&c.run({id:h});l.set(h,{conversationId:a,lastUpdatedDate:p}),s.run({id:e,newId:h,newSenderId:n.replace(a,m)})}n.info(`Updated ${a.length} sender keys: updated: ${u}, deleted: ${d}, skipped: ${f}`)},d=t=>{let i=e.prepare(`SELECT id, conversationId FROM SESSIONS`).all();n.info(`Updating ${i.length} sessions`);let a=e.prepare(`
      UPDATE sessions
      SET
        id = $newId,
        ourUuid = $ourUuid,
        uuid = $uuid,
        json = json_set(
          sessions.json,
          '$.id',
          $newId,
          '$.uuid',
          $uuid,
          '$.ourUuid',
          $ourUuid
        )
      WHERE
        id = $id
      `),s=e.prepare(`DELETE FROM sessions WHERE id = $id`),c=new Map,l=0,u=0,d=0;for(let{id:e,conversationId:n}of i){let i=r.get({conversationId:n});if(!i){u+=1,s.run({id:e});continue}let f=`${t}:${e.replace(n,i)}`,p=c.get(f);if(p?d+=1:l+=1,p&&o(n,p.conversationId)<0){s.run({id:e});continue}else p&&s.run({id:f});c.set(f,{conversationId:n}),a.run({id:e,newId:f,uuid:i,ourUuid:t})}n.info(`Updated ${i.length} sessions: updated: ${l}, deleted: ${u}, skipped: ${d}`)},f=()=>{let t=e.prepare(`SELECT id FROM identityKeys`).all();n.info(`Updating ${t.length} identity keys`);let i=e.prepare(`
      UPDATE OR REPLACE identityKeys
      SET
        id = $newId,
        json = json_set(
          identityKeys.json,
          '$.id',
          $newId
        )
      WHERE
        id = $id
      `),a=0;for(let{id:e}of t){let t=r.get({conversationId:e}),n;t?(a+=1,n=t):n=`conversation:${e}`,i.run({id:e,newId:n})}n.info(`Migrated ${a} identity keys`)};e.exec(`
    -- Change type of 'id' column from INTEGER to STRING

    ALTER TABLE preKeys
    RENAME TO old_preKeys;

    ALTER TABLE signedPreKeys
    RENAME TO old_signedPreKeys;

    CREATE TABLE preKeys(
      id STRING PRIMARY KEY ASC,
      json TEXT
    );
    CREATE TABLE signedPreKeys(
      id STRING PRIMARY KEY ASC,
      json TEXT
    );

    -- sqlite handles the type conversion
    INSERT INTO preKeys SELECT * FROM old_preKeys;
    INSERT INTO signedPreKeys SELECT * FROM old_signedPreKeys;

    DROP TABLE old_preKeys;
    DROP TABLE old_signedPreKeys;

    -- Alter sessions

    ALTER TABLE sessions
      ADD COLUMN ourUuid STRING;

    ALTER TABLE sessions
      ADD COLUMN uuid STRING;
    `);let p=_(e);if(!i.hi(p)){let e=s();e>0&&n.error(`no uuid is available, erased ${e} sessions/keys`);return}l(p),u(p),d(p),c(p),f()}t.Fn();function y(e,n){e.exec(`
    DROP TRIGGER messages_on_delete;

    CREATE TRIGGER messages_on_delete AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
      DELETE FROM sendLogPayloads WHERE id IN (
        SELECT payloadId FROM sendLogMessageIds
        WHERE messageId = old.id
      );
      DELETE FROM reactions WHERE rowid IN (
        SELECT rowid FROM reactions
        WHERE messageId = old.id
      );
    END;
  `);let r=e.prepare(`SELECT id FROM messages ORDER BY id ASC;`,{pluck:!0}).all(),i=e.prepare(`SELECT rowid, messageId FROM reactions;`).all(),a=new Set(r),o=[];i.forEach(e=>{a.has(e.messageId)||o.push(e.rowid)});function s(t,n){e.prepare(`
      DELETE FROM reactions
      WHERE rowid IN ( ${t.map(()=>`?`).join(`, `)} );
      `,{persistent:n}).run(t)}o.length>0&&(n.info(`Deleting ${o.length} orphaned reactions`),t.Cn(e,o,s))}i.nr(),t.Fn();const{omit:b}=h.default;function x(e,n){let r=e.prepare(`
  SELECT uuid
  FROM
    conversations
  WHERE
    id = $conversationId
  `,{pluck:!0}),a=e.prepare(`
    UPDATE conversations SET
      json = $json,
      members = $members
    WHERE id = $id;
    `),o=e.prepare(`
    UPDATE messages SET
      json = $json,
      sourceUuid = $sourceUuid
    WHERE id = $id;
    `),s=e=>{let i=e,o=e,s=`(${i.id}) groupv2(${i.groupId})`;for(let e of[`membersV2`,`pendingMembersV2`,`pendingAdminApprovalV2`]){let a=i[e];if(!Array.isArray(a))continue;let c=0,l=a.map(t=>{let i=r.get({conversationId:t.conversationId});if(!i){n.warn(`${s}.${e} UUID not found for ${t.conversationId}`);return}let a={...b(t,`conversationId`),uuid:i};if(!(`addedByUserId`in t)||!t.addedByUserId)return a;let o=r.get({conversationId:t.addedByUserId});return o?(c+=1,{...a,addedByUserId:o}):a}).filter(t.Va);o={...o,[e]:l},a.length!==0&&n.info(`migrated ${a.length} ${e} entries to ${l.length} for ${s}`),c>0&&n.info(`migrated ${c} addedByUserId in ${e} for ${s}`)}if(o===e)return;let c;c=o.membersV2?o.membersV2.map(e=>e.uuid).join(` `):o.members?o.members.join(` `):null,a.run({id:o.id,json:t.Ln(o),members:c})},c=e=>{let{id:a,groupV2Change:s,sourceUuid:c,invitedGV2Members:l}=e,u=e;if(s){t.aa(u.groupV2Change,`Pacify typescript`);let e=r.get({conversationId:s.from});u=e?{...u,groupV2Change:{...u.groupV2Change,from:e}}:{...u,groupV2Change:b(u.groupV2Change,[`from`])};let i=!1,o=s.details.map((e,o)=>{let s=u.groupV2Change?.details[o];t.aa(s,`Pacify typescript`);let c=s;for(let o of[`conversationId`,`inviter`]){let s=e[o],l=o===`conversationId`?`uuid`:o;if(s===void 0)continue;i=!0;let u=r.get({conversationId:s});if(!(o===`inviter`&&!u)){if(!u){n.warn(`${a}.groupV2Change.details.${o} UUID not found for ${s}`);return}t.aa(c.type===e.type,`Pacify typescript`),c={...b(c,o),[l]:u}}}return c}).filter(t.Va);i&&(u={...u,groupV2Change:{...u.groupV2Change,details:o}})}if(c){let e=r.get({conversationId:c});e&&(u={...u,sourceUuid:e})}if(l){let e=l.map(({addedByUserId:e,conversationId:o},s)=>{let c=r.get({conversationId:o}),l=u.invitedGV2Members&&u.invitedGV2Members[s];if(t.aa(l!==void 0,`Pacify typescript`),!c){n.warn(`${a}.invitedGV2Members UUID not found for ${o}`);return}let d={...b(l,[`conversationId`]),uuid:c};if(!e)return d;let f=r.get({conversationId:e});return f?{...d,addedByUserId:i.rr(f,`migration-43`)}:d}).filter(t.Va);u={...u,invitedGV2Members:e}}return u===e?!1:(o.run({id:u.id,json:JSON.stringify(u),sourceUuid:u.sourceUuid??null}),!0)},l=e.prepare(`
    SELECT json
    FROM conversations
    ORDER BY id ASC;
    `,{pluck:!0}).all().map(e=>t.In(e));n.info(`About to iterate through ${l.length} conversations`);for(let e of l)s(e);let u=t.An(e,`messages`);n.info(`About to iterate through ${u} messages`);let d=0;for(let n of new t.Sn(e,`messages`))c(n)&&(d+=1);n.info(`Updated ${d} messages`)}function S(e){e.exec(`
    CREATE TABLE badges(
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      descriptionTemplate TEXT NOT NULL
    );

    CREATE TABLE badgeImageFiles(
      badgeId TEXT REFERENCES badges(id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
      'order' INTEGER NOT NULL,
      url TEXT NOT NULL,
      localPath TEXT,
      theme TEXT NOT NULL
    );
    `)}function ee(e){e.exec(`
    --- Add column to messages table

    ALTER TABLE messages ADD COLUMN storyId STRING;

    --- Update important message indices

    DROP INDEX   messages_conversation;
    CREATE INDEX messages_conversation ON messages
      (conversationId, type, storyId, received_at);

    DROP INDEX   messages_unread;
    CREATE INDEX messages_unread ON messages
      (conversationId, readStatus, type, storyId) WHERE readStatus IS NOT NULL;

    --- Update attachment indices for All Media views

    DROP INDEX   messages_hasAttachments;
    CREATE INDEX messages_hasAttachments
      ON messages (conversationId, hasAttachments, received_at)
      WHERE type IS NOT 'story' AND storyId IS NULL;

    DROP INDEX   messages_hasFileAttachments;
    CREATE INDEX messages_hasFileAttachments
      ON messages (conversationId, hasFileAttachments, received_at)
      WHERE type IS NOT 'story' AND storyId IS NULL;

    DROP INDEX   messages_hasVisualMediaAttachments;
    CREATE INDEX messages_hasVisualMediaAttachments
      ON messages (conversationId, hasVisualMediaAttachments, received_at)
      WHERE type IS NOT 'story' AND storyId IS NULL;

    --- Message insert/update triggers to exclude stories and story replies

    DROP   TRIGGER messages_on_insert;
    -- Note: any changes to this trigger must be reflected in 
    -- Server.ts: enableMessageInsertTriggersAndBackfill
    CREATE TRIGGER messages_on_insert AFTER INSERT ON messages
    WHEN new.isViewOnce IS NOT 1 AND new.storyId IS NULL
    BEGIN
      INSERT INTO messages_fts
        (rowid, body)
      VALUES
        (new.rowid, new.body);
    END;

    DROP   TRIGGER messages_on_update;
    CREATE TRIGGER messages_on_update AFTER UPDATE ON messages
    WHEN
      (new.body IS NULL OR old.body IS NOT new.body) AND
       new.isViewOnce IS NOT 1 AND new.storyId IS NULL
    BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
      INSERT INTO messages_fts
        (rowid, body)
      VALUES
        (new.rowid, new.body);
    END;

    --- Update delete trigger to remove storyReads

    --- Note: for future updates to this trigger, be sure to update Server.ts/removeAll()
    ---       (it deletes and re-adds this trigger for performance)
    DROP   TRIGGER messages_on_delete;
    CREATE TRIGGER messages_on_delete AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
      DELETE FROM sendLogPayloads WHERE id IN (
        SELECT payloadId FROM sendLogMessageIds
        WHERE messageId = old.id
      );
      DELETE FROM reactions WHERE rowid IN (
        SELECT rowid FROM reactions
        WHERE messageId = old.id
      );
      DELETE FROM storyReads WHERE storyId = old.storyId;
    END;

    --- Story Read History

    CREATE TABLE storyReads (
      authorId STRING NOT NULL,
      conversationId STRING NOT NULL,
      storyId STRING NOT NULL,
      storyReadDate NUMBER NOT NULL,

      PRIMARY KEY (authorId, storyId)
    );

    CREATE INDEX storyReads_data ON storyReads (
      storyReadDate, authorId, conversationId
    );

    --- Story Distribution Lists

    CREATE TABLE storyDistributions(
      id STRING PRIMARY KEY NOT NULL,
      name TEXT,

      avatarUrlPath TEXT,
      avatarKey BLOB,
      senderKeyInfoJson STRING
    );

    CREATE TABLE storyDistributionMembers(
      listId STRING NOT NULL REFERENCES storyDistributions(id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
      uuid STRING NOT NULL,

      PRIMARY KEY (listId, uuid)
    )
    `)}function te(e){e.exec(`
    --- Add column to messages table

    ALTER TABLE messages
    ADD COLUMN
    isStory INTEGER
    GENERATED ALWAYS
    AS (type = 'story');

    --- Update important message indices

    DROP INDEX   messages_conversation;
    CREATE INDEX messages_conversation ON messages
      (conversationId, isStory, storyId, received_at, sent_at);
    `)}function C(e,t){e.exec(`
    DROP INDEX   messages_conversation;

    ALTER TABLE messages
      DROP COLUMN isStory;
    ALTER TABLE messages
      ADD COLUMN isStory INTEGER
      GENERATED ALWAYS AS (type IS 'story');

    ALTER TABLE messages
      ADD COLUMN isChangeCreatedByUs INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE messages
      ADD COLUMN shouldAffectActivity INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'group-v1-migration',
          'message-history-unsynced',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change',

          'keychange'
        )
      );

    ALTER TABLE messages
      ADD COLUMN shouldAffectPreview INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'group-v1-migration',
          'message-history-unsynced',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    ALTER TABLE messages
      ADD COLUMN isUserInitiatedMessage INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'group-v1-migration',
          'message-history-unsynced',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change',

          'group-v2-change',
          'keychange'
        )
      );

    ALTER TABLE messages
      ADD COLUMN isTimerChangeFromSync INTEGER
      GENERATED ALWAYS AS (
        json_extract(json, '$.expirationTimerUpdate.fromSync') IS 1
      );

    ALTER TABLE messages
      ADD COLUMN isGroupLeaveEvent INTEGER
      GENERATED ALWAYS AS (
        type IS 'group-v2-change' AND
        json_array_length(json_extract(json, '$.groupV2Change.details')) IS 1 AND
        json_extract(json, '$.groupV2Change.details[0].type') IS 'member-remove' AND
        json_extract(json, '$.groupV2Change.from') IS NOT NULL AND
        json_extract(json, '$.groupV2Change.from') IS json_extract(json, '$.groupV2Change.details[0].uuid')
      );

    ALTER TABLE messages
      ADD COLUMN isGroupLeaveEventFromOther INTEGER
      GENERATED ALWAYS AS (
        isGroupLeaveEvent IS 1
        AND
        isChangeCreatedByUs IS 0
      );

    CREATE INDEX messages_conversation ON messages
      (conversationId, isStory, storyId, received_at, sent_at);

    CREATE INDEX messages_preview ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther, expiresAt, received_at, sent_at);

    CREATE INDEX messages_activity ON messages
      (conversationId, shouldAffectActivity, isTimerChangeFromSync, isGroupLeaveEventFromOther, received_at, sent_at);

    CREATE INDEX message_user_initiated ON messages (isUserInitiatedMessage);
    `);let n=_(e);n?e.prepare(`
      UPDATE messages SET
        isChangeCreatedByUs = json_extract(json, '$.groupV2Change.from') IS $ourUuid;
      `).run({ourUuid:n}):t.info(`our UUID not found`)}function ne(e){e.exec(`
    DROP INDEX   message_user_initiated;

    CREATE INDEX message_user_initiated ON messages (conversationId, isUserInitiatedMessage);
    `)}function re(e){e.exec(`
    DROP INDEX messages_preview;

    -- Note the omitted 'expiresAt' column in the index. If it is present
    -- sqlite can't ORDER BY received_at, sent_at using this index.
    CREATE INDEX messages_preview ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther, received_at, sent_at);
    `)}function ie(e){e.exec(`
    DROP INDEX messages_unread;

    -- Note: here we move to the modern isStory/storyId fields and add received_at/sent_at.
    CREATE INDEX messages_unread ON messages
      (conversationId, readStatus, isStory, storyId, received_at, sent_at) WHERE readStatus IS NOT NULL;
    `)}n.m();function ae(e,t){let r=e.prepare(`DELETE FROM jobs WHERE queueType = $queueType`),i=Rp(e,`reactions`);r.run({queueType:`reactions`});let a=e.prepare(`SELECT conversationId FROM messages WHERE id IS ?`);i.forEach(r=>{let{data:i,id:o}=r;if(!n.h(i)){t.warn(`reactions queue job ${o} was missing valid data`);return}let{messageId:s}=i;if(typeof s!=`string`){t.warn(`reactions queue job ${o} had a non-string messageId`);return}let c=a.get([s]);if(!c){t.warn(`Unable to find message for reaction job ${o}`);return}let{conversationId:l}=c;if(typeof l!=`string`){t.warn(`reactions queue job ${o} had a non-string conversationId`);return}X(e,{...r,queueType:`conversation`,data:{...i,type:`Reaction`,conversationId:l}})});let o=Rp(e,`normal send`);r.run({queueType:`normal send`}),o.forEach(r=>{let{data:i,id:a}=r;if(!n.h(i)){t.warn(`normal send queue job ${a} was missing valid data`);return}X(e,{...r,queueType:`conversation`,data:{...i,type:`NormalMessage`}})})}function oe(e){e.exec(`
    -- Create indices that don't have storyId in them so that
    -- '_storyIdPredicate' could be optimized.

    -- See migration 47
    CREATE INDEX messages_conversation_no_story_id ON messages
      (conversationId, isStory, received_at, sent_at);

    -- See migration 50
    CREATE INDEX messages_unread_no_story_id ON messages
      (conversationId, readStatus, isStory, received_at, sent_at)
      WHERE readStatus IS NOT NULL;
    `)}t.Fn();function se(e,n){let r=e.prepare(`
      UPDATE conversations SET
        json = json_patch(json, $jsonPatch)
      WHERE id = $id;
    `),i=e=>{let t=e,i=`(${t.id}) groupv2(${t.groupId})`;if(!t.bannedMembersV2?.length)return!1;let a={bannedMembersV2:t.bannedMembersV2.map(e=>({uuid:e,timestamp:0}))};return n.info(`Updating ${i} with ${t.bannedMembersV2.length} banned members`),r.run({id:t.id,jsonPatch:JSON.stringify(a)}),!0},a=e.prepare(`
        SELECT json
        FROM conversations
        WHERE type = 'group'
        ORDER BY id ASC;
      `,{pluck:!0}).all().map(e=>t.In(e));n.info(`About to iterate through ${a.length} conversations`);let o=0;for(let e of a)o+=+!!i(e);n.info(`Updated ${o} conversations`)}function ce(e){e.exec(`
      ALTER TABLE unprocessed ADD COLUMN receivedAtCounter INTEGER;
    `)}n.m(),i.Br();function le(e,t){let r=e.prepare(`DELETE FROM jobs WHERE queueType = $queueType`),a=Rp(e,`report spam`);r.run({queueType:`report spam`}),a.forEach(r=>{let{data:a,id:o}=r;if(!n.h(a)){t.warn(`report spam queue job ${o} was missing valid data`);return}let{e164:s,serverGuids:c}=a;if(typeof s!=`string`){t.warn(`report spam queue job ${o} had a non-string e164`);return}if(!i.Hr(c)){t.warn(`report spam queue job ${o} had a non-iterable serverGuids`);return}X(e,{...r,queueType:`report spam`,data:{uuid:s,serverGuids:c}})})}t.Y(),i.T();function ue(e){e.exec(`
    --- Add column to messages table

    ALTER TABLE messages ADD COLUMN seenStatus NUMBER default 0;

    --- Add index to make searching on this field easy

    CREATE INDEX messages_unseen_no_story ON messages
      (conversationId, seenStatus, isStory, received_at, sent_at)
      WHERE
        seenStatus IS NOT NULL;

    CREATE INDEX messages_unseen_with_story ON messages
      (conversationId, seenStatus, isStory, storyId, received_at, sent_at)
      WHERE
        seenStatus IS NOT NULL;

    --- Update seenStatus to UnseenStatus.Unseen for certain messages
    --- (NULL included because 'timer-notification' in 1:1 convos had type = NULL)

    UPDATE messages
      SET
        seenStatus = ${i.w.Unseen}
      WHERE
        readStatus = ${i.rt.Unread} AND
        (
          type IS NULL
          OR
          type IN (
            'call-history',
            'change-number-notification',
            'chat-session-refreshed',
            'delivery-issue',
            'group',
            'incoming',
            'keychange',
            'timer-notification',
            'verified-change'
          )
        );

    --- Set readStatus to ReadStatus.Read for all other message types

    UPDATE messages
      SET
        readStatus = ${i.rt.Read}
      WHERE
        readStatus = ${i.rt.Unread} AND
        type IS NOT NULL AND
        type NOT IN (
          'call-history',
          'change-number-notification',
          'chat-session-refreshed',
          'delivery-issue',
          'group',
          'incoming',
          'keychange',
          'timer-notification',
          'verified-change'
        );
    `)}function de(e){e.exec(`
    DELETE FROM messages
    WHERE type IS 'message-history-unsynced';
    `)}i.it(),i.T();function fe(e){e.exec(`
    --- Promote unread status in JSON to SQL column

    -- NOTE: This was disabled because the 'unread' json field was deprecated
    -- in b0750e5f4e1f79f0f177b17cbe06d688431f948d, but the old value was kept
    -- in the messages created before the release of that commit.
    --
    -- UPDATE messages
    --   SET
    --     readStatus = ${i.rt.Unread},
    --     seenStatus = ${i.w.Unseen}
    --   WHERE
    --     json_extract(json, '$.unread') IS true OR
    --     json_extract(json, '$.unread') IS 1;

    --- Clean up all old messages that still have a null read status
    ---   Note: we don't need to update seenStatus, because that was defaulted to zero

    UPDATE messages
      SET
        readStatus = ${i.rt.Read}
      WHERE
        readStatus IS NULL;

    --- Re-run unseen/unread queries from migration 56

    UPDATE messages
      SET
        seenStatus = ${i.w.Unseen}
      WHERE
        readStatus = ${i.rt.Unread} AND
        (
          type IS NULL
          OR
          type IN (
            'call-history',
            'change-number-notification',
            'chat-session-refreshed',
            'delivery-issue',
            'group',
            'incoming',
            'keychange',
            'timer-notification',
            'verified-change'
          )
        );

    UPDATE messages
      SET
        readStatus = ${i.rt.Read}
      WHERE
        readStatus = ${i.rt.Unread} AND
        type IS NOT NULL AND
        type NOT IN (
          'call-history',
          'change-number-notification',
          'chat-session-refreshed',
          'delivery-issue',
          'group',
          'incoming',
          'keychange',
          'timer-notification',
          'verified-change'
        );

    --- (new) Ensure these message types are not unread, just unseen

    UPDATE messages
      SET
        readStatus = ${i.rt.Read}
      WHERE
        readStatus = ${i.rt.Unread} AND
        (
          type IN (
            'change-number-notification',
            'keychange'
          )
        );

    --- (new) Ensure that these message types are neither unseen nor unread

    UPDATE messages
      SET
        readStatus = ${i.rt.Read},
        seenStatus = ${i.w.Seen}
      WHERE
        type IN (
          'group-v1-migration',
          'message-history-unsynced',
          'outgoing',
          'profile-change',
          'universal-timer-notification'
        );

    --- Make sure JSON reflects SQL columns

    UPDATE messages
      SET
        json = json_patch(
          json,
          json_object(
            'readStatus', readStatus,
            'seenStatus', seenStatus
          )
        )
      WHERE
        readStatus IS NOT NULL OR
        seenStatus IS NOT 0;
    `)}function w(e){e.exec(`
      CREATE INDEX unprocessed_byReceivedAtCounter ON unprocessed
        (receivedAtCounter)
    `)}function pe(e){e.exec(`
    DROP INDEX expiring_message_by_conversation_and_received_at;

    CREATE INDEX expiring_message_by_conversation_and_received_at
      ON messages
      (
        conversationId,
        storyId,
        expirationStartTimestamp,
        expireTimer,
        received_at
      )
      WHERE isStory IS 0 AND type IS 'incoming';
    `)}function me(e){e.exec(`
    ALTER TABLE storyDistributions DROP COLUMN avatarKey;
    ALTER TABLE storyDistributions DROP COLUMN avatarUrlPath;

    ALTER TABLE storyDistributions ADD COLUMN deletedAtTimestamp INTEGER;
    ALTER TABLE storyDistributions ADD COLUMN allowsReplies INTEGER;
    ALTER TABLE storyDistributions ADD COLUMN isBlockList INTEGER;

    ALTER TABLE storyDistributions ADD COLUMN storageID STRING;
    ALTER TABLE storyDistributions ADD COLUMN storageVersion INTEGER;
    ALTER TABLE storyDistributions ADD COLUMN storageUnknownFields BLOB;
    ALTER TABLE storyDistributions ADD COLUMN storageNeedsSync INTEGER;

    ALTER TABLE messages ADD COLUMN storyDistributionListId STRING;

    CREATE INDEX messages_by_distribution_list
      ON messages(storyDistributionListId, received_at)
      WHERE storyDistributionListId IS NOT NULL;
    `)}function he(e){e.exec(`
    ALTER TABLE sendLogPayloads ADD COLUMN urgent INTEGER;
    `)}function ge(e){e.exec(`
    ALTER TABLE unprocessed ADD COLUMN urgent INTEGER;
    `)}function _e(e){e.exec(`
    ALTER TABLE preKeys
      ADD COLUMN ourUuid STRING
      GENERATED ALWAYS AS (json_extract(json, '$.ourUuid'));

    CREATE INDEX preKeys_ourUuid ON preKeys (ourUuid);

    ALTER TABLE signedPreKeys
      ADD COLUMN ourUuid STRING
      GENERATED ALWAYS AS (json_extract(json, '$.ourUuid'));

    CREATE INDEX signedPreKeys_ourUuid ON signedPreKeys (ourUuid);
    `)}function ve(e){e.exec(`
    ALTER TABLE sticker_packs ADD COLUMN position INTEGER DEFAULT 0 NOT NULL;
    ALTER TABLE sticker_packs ADD COLUMN storageID STRING;
    ALTER TABLE sticker_packs ADD COLUMN storageVersion INTEGER;
    ALTER TABLE sticker_packs ADD COLUMN storageUnknownFields BLOB;
    ALTER TABLE sticker_packs
    ADD COLUMN storageNeedsSync
    INTEGER DEFAULT 0 NOT NULL;

    CREATE TABLE uninstalled_sticker_packs (
      id STRING NOT NULL PRIMARY KEY,
      uninstalledAt NUMBER NOT NULL,
      storageID STRING,
      storageVersion NUMBER,
      storageUnknownFields BLOB,
      storageNeedsSync INTEGER NOT NULL
    );

    -- Set initial position

    UPDATE sticker_packs
    SET
      position = (row_number - 1),
      storageNeedsSync = 1
    FROM (
      SELECT id, row_number() OVER (ORDER BY lastUsed DESC) as row_number
      FROM sticker_packs
    ) as ordered_pairs
    WHERE sticker_packs.id IS ordered_pairs.id;

    -- See: getAllStickerPacks

    CREATE INDEX sticker_packs_by_position_and_id ON sticker_packs (
      position ASC,
      id ASC
    );
    `)}function ye(e){e.exec(`
    ALTER TABLE sendLogPayloads
    ADD COLUMN hasPniSignatureMessage INTEGER DEFAULT 0 NOT NULL;
    `)}function be(e){e.exec(`
    ALTER TABLE unprocessed ADD COLUMN story INTEGER;
    `)}function xe(e){e.exec(`
    ALTER TABLE messages
      DROP COLUMN deprecatedSourceDevice;
    ALTER TABLE unprocessed
      DROP COLUMN deprecatedSourceDevice;
    `)}function Se(e){e.exec(`
    DROP TABLE IF EXISTS groupCallRings;

    CREATE TABLE groupCallRingCancellations(
      ringId INTEGER PRIMARY KEY,
      createdAt INTEGER NOT NULL
    );
    `)}function Ce(e){e.exec(`
    CREATE INDEX messages_by_storyId ON messages (storyId);
    `)}function we(e){e.exec(`
    --- These will be re-added below
    DROP INDEX messages_preview;
    DROP INDEX messages_activity;
    DROP INDEX message_user_initiated;

    --- These will also be re-added below
    ALTER TABLE messages DROP COLUMN shouldAffectActivity;
    ALTER TABLE messages DROP COLUMN shouldAffectPreview;
    ALTER TABLE messages DROP COLUMN isUserInitiatedMessage;

    --- Note: These generated columns were originally introduced in migration 47, and
    ---       are mostly the same
    
    --- Based on the current list (model-types.ts), the types which DO affect activity:
    ---   NULL (old, malformed data)
    ---   call-history
    ---   chat-session-refreshed (deprecated)
    ---   delivery-issue
    ---   group (deprecated)
    ---   group-v2-change
    ---   incoming
    ---   outgoing
    ---   timer-notification

    --- (change: added conversation-merge, keychange, and phone-number-discovery)
    ALTER TABLE messages
      ADD COLUMN shouldAffectActivity INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'conversation-merge',
          'group-v1-migration',
          'keychange',
          'message-history-unsynced',
          'phone-number-discovery',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    --- (change: added conversation-merge and phone-number-discovery
    ---    (now matches the above list)
    ALTER TABLE messages
      ADD COLUMN shouldAffectPreview INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'conversation-merge',
          'group-v1-migration',
          'keychange',
          'message-history-unsynced',
          'phone-number-discovery',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    --- Note: This list only differs from the above on these types:
    ---   group-v2-change

    --- (change: added conversation-merge and phone-number-discovery
    ALTER TABLE messages
      ADD COLUMN isUserInitiatedMessage INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'conversation-merge',
          'group-v1-migration',
          'group-v2-change',
          'keychange',
          'message-history-unsynced',
          'phone-number-discovery',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    CREATE INDEX messages_preview ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther, expiresAt, received_at, sent_at);

    CREATE INDEX messages_activity ON messages
      (conversationId, shouldAffectActivity, isTimerChangeFromSync, isGroupLeaveEventFromOther, received_at, sent_at);

    CREATE INDEX message_user_initiated ON messages (isUserInitiatedMessage);
    `)}function Te(e){e.exec(`
    ALTER TABLE messages
      ADD COLUMN callId TEXT
      GENERATED ALWAYS AS (
        json_extract(json, '$.callHistoryDetails.callId')
      );
    ALTER TABLE messages
      ADD COLUMN callMode TEXT
      GENERATED ALWAYS AS (
        json_extract(json, '$.callHistoryDetails.callMode')
      );
    CREATE INDEX messages_call ON messages
      (conversationId, type, callMode, callId);
    `)}function Ee(e){e.exec(`
    --- Delete deprecated notifications
    DELETE FROM messages WHERE type IS 'phone-number-discovery';

    --- These will be re-added below
    DROP INDEX messages_preview;
    DROP INDEX messages_activity;
    DROP INDEX message_user_initiated;

    --- These will also be re-added below
    ALTER TABLE messages DROP COLUMN shouldAffectActivity;
    ALTER TABLE messages DROP COLUMN shouldAffectPreview;
    ALTER TABLE messages DROP COLUMN isUserInitiatedMessage;

    --- Note: These generated columns were originally introduced in migration 71, and
    ---       are mostly the same

    --- (change: removed phone-number-discovery)
    ALTER TABLE messages
      ADD COLUMN shouldAffectActivity INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'conversation-merge',
          'group-v1-migration',
          'keychange',
          'message-history-unsynced',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    --- (change: removed phone-number-discovery
    ---    (now matches the above list)
    ALTER TABLE messages
      ADD COLUMN shouldAffectPreview INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'conversation-merge',
          'group-v1-migration',
          'keychange',
          'message-history-unsynced',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    --- Note: This list only differs from the above on these types:
    ---   group-v2-change

    --- (change: removed phone-number-discovery
    ALTER TABLE messages
      ADD COLUMN isUserInitiatedMessage INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'conversation-merge',
          'group-v1-migration',
          'group-v2-change',
          'keychange',
          'message-history-unsynced',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    CREATE INDEX messages_preview ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther, expiresAt, received_at, sent_at);

    CREATE INDEX messages_activity ON messages
      (conversationId, shouldAffectActivity, isTimerChangeFromSync, isGroupLeaveEventFromOther, received_at, sent_at);

    CREATE INDEX message_user_initiated ON messages (isUserInitiatedMessage);
    `)}function De(e){e.exec(`
    -- Previously: (isUserInitiatedMessage)
    DROP INDEX message_user_initiated;

    CREATE INDEX message_user_initiated ON messages (conversationId, isUserInitiatedMessage);

    -- Previously: (unread, conversationId)
    DROP INDEX reactions_unread;

    CREATE INDEX reactions_unread ON reactions (
      conversationId,
      unread
    );
    `)}function Oe(){}function ke(e){e.exec(`
    -- Re-created below
    DROP INDEX IF EXISTS message_expires_at;
    DROP INDEX IF EXISTS messages_preview;

    -- Create non-null expiresAt column
    ALTER TABLE messages
      DROP COLUMN expiresAt;

    ALTER TABLE messages
      ADD COLUMN
      expiresAt INT
      GENERATED ALWAYS
      AS (ifnull(
        expirationStartTimestamp + (expireTimer * 1000),
        ${2**53-1}
      ));

    -- Re-create indexes
    -- Note the "s" at the end of "messages"
    CREATE INDEX messages_expires_at ON messages (
      expiresAt
    );

    -- Note that expiresAt is intentionally dropped from the index since
    -- expiresAt > $now is likely to be true so we just try selecting it
    -- *after* ordering by received_at/sent_at.
    CREATE INDEX messages_preview ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther,
       received_at, sent_at);
    CREATE INDEX messages_preview_without_story ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther,
       received_at, sent_at) WHERE storyId IS NULL;
    `)}function Ae(e){e.exec(`
    -- Create FTS table with custom tokenizer from
    -- @signalapp/sqlcipher.

    DROP TABLE messages_fts;

    CREATE VIRTUAL TABLE messages_fts USING fts5(
      body,
      tokenize = 'signal_tokenizer'
    );

    -- Reindex messages
    -- Based on messages_on_insert trigger from migrations/45-stories.ts

    INSERT INTO messages_fts (rowid, body)
    SELECT rowid, body
    FROM messages
    WHERE isViewOnce IS NOT 1 AND storyId IS NULL;
    `)}n.m();function je(e,t){let r=e.prepare(`DELETE FROM jobs WHERE queueType = $queueType`),i=[{queueType:`delivery receipts`,jobDataKey:`deliveryReceipts`,jobDataIsArray:!0,newReceiptsType:`deliveryReceipt`},{queueType:`read receipts`,jobDataKey:`readReceipts`,jobDataIsArray:!0,newReceiptsType:`readReceipt`},{queueType:`viewed receipts`,jobDataKey:`viewedReceipt`,jobDataIsArray:!1,newReceiptsType:`viewedReceipt`}],a=e.prepare(`SELECT conversationId FROM messages WHERE id IS ?`);for(let o of i){let i=Rp(e,o.queueType);r.run({queueType:o.queueType}),i.forEach(r=>{let{data:i,id:s}=r;if(!n.h(i)){t.warn(`${o.queueType} queue job ${s} was missing valid data`);return}let{messageId:c}=i;if(typeof c!=`string`){t.warn(`${o.queueType} queue job ${s} had a non-string messageId`);return}let l=a.get([c]);if(!l){t.warn(`Unable to find message for ${o.queueType} job ${s}`);return}let{conversationId:u}=l;if(typeof u!=`string`){t.warn(`${o.queueType} queue job ${s} had a non-string conversationId`);return}let d=o.jobDataIsArray?i[o.jobDataKey]:[i[o.jobDataKey]];if(!Array.isArray(d)){t.warn(`${o.queueType} queue job ${s} had a non-array ${o.jobDataKey}`);return}let f=[];for(let e of d){if(!n.h(e)){t.warn(`${o.queueType} queue job ${s} had a non-record receipt`);continue}f.push({...e,conversationId:u})}X(e,{...r,queueType:`conversation`,data:{type:`Receipts`,conversationId:u,receiptsType:o.newReceiptsType,receipts:f}})})}}function Me(e){e.exec(`
    DROP INDEX   messages_hasVisualMediaAttachments;
    CREATE INDEX messages_hasVisualMediaAttachments
      ON messages (
        conversationId, isStory, storyId,
        hasVisualMediaAttachments, received_at, sent_at
      )
      WHERE hasVisualMediaAttachments IS 1;
  `)}function Ne(e){e.exec(`
    CREATE TABLE edited_messages(
      fromId STRING,
      messageId STRING REFERENCES messages(id)
        ON DELETE CASCADE,
      sentAt INTEGER,
      readStatus INTEGER
    );

    CREATE INDEX edited_messages_sent_at ON edited_messages (sentAt);
  `)}function Pe(e){e.exec(`
    --- These will be re-added below
    DROP INDEX messages_preview;
    DROP INDEX messages_preview_without_story;
    DROP INDEX messages_activity;
    DROP INDEX message_user_initiated;

    --- These will also be re-added below
    ALTER TABLE messages DROP COLUMN shouldAffectActivity;
    ALTER TABLE messages DROP COLUMN shouldAffectPreview;
    ALTER TABLE messages DROP COLUMN isUserInitiatedMessage;

    --- Note: These generated columns were previously modified in
    ---       migration 73, and are mostly the same

    --- (change: added contact-removed-notification)
    ALTER TABLE messages
      ADD COLUMN shouldAffectActivity INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'contact-removed-notification',
          'conversation-merge',
          'group-v1-migration',
          'keychange',
          'message-history-unsynced',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    --- (change: added contact-removed-notification)
    ALTER TABLE messages
      ADD COLUMN shouldAffectPreview INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'contact-removed-notification',
          'conversation-merge',
          'group-v1-migration',
          'keychange',
          'message-history-unsynced',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    --- (change: added contact-removed-notification)
    ALTER TABLE messages
      ADD COLUMN isUserInitiatedMessage INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type NOT IN (
          'change-number-notification',
          'contact-removed-notification',
          'conversation-merge',
          'group-v1-migration',
          'group-v2-change',
          'keychange',
          'message-history-unsynced',
          'profile-change',
          'story',
          'universal-timer-notification',
          'verified-change'
        )
      );

    --- From migration 76
    CREATE INDEX messages_preview ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther,
       received_at, sent_at);

    --- From migration 76
    CREATE INDEX messages_preview_without_story ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther,
       received_at, sent_at) WHERE storyId IS NULL;

    --- From migration 73
    CREATE INDEX messages_activity ON messages
      (conversationId, shouldAffectActivity, isTimerChangeFromSync, isGroupLeaveEventFromOther, received_at, sent_at);

    --- From migration 74
    CREATE INDEX message_user_initiated ON messages (conversationId, isUserInitiatedMessage);
    `)}function Fe(e){e.exec(`
    ALTER TABLE edited_messages DROP COLUMN fromId;
    ALTER TABLE edited_messages ADD COLUMN conversationId STRING;

    CREATE INDEX edited_messages_unread ON edited_messages (readStatus, conversationId);
  `)}function Ie(e){e.exec(`
    ALTER TABLE messages
      ADD COLUMN mentionsMe INTEGER NOT NULL DEFAULT 0;

    -- one which includes story data...
    CREATE INDEX messages_unread_mentions ON messages
      (conversationId, readStatus, mentionsMe, isStory, storyId, received_at, sent_at)
      WHERE readStatus IS NOT NULL;

    -- ...and one which doesn't, so storyPredicate works as expected
    CREATE INDEX messages_unread_mentions_no_story_id ON messages
      (conversationId, readStatus, mentionsMe, isStory, received_at, sent_at)
      WHERE isStory IS 0 AND readStatus IS NOT NULL;
    `)}function Le(e){let t=`
    SELECT messages.id, bodyRanges.value ->> 'mentionUuid' as mentionUuid, bodyRanges.value ->> 'start' as start, bodyRanges.value ->> 'length' as length 
    FROM messages, json_each(messages.json ->> 'bodyRanges') as bodyRanges
    WHERE bodyRanges.value ->> 'mentionUuid' IS NOT NULL
  `;e.exec(`
    DROP TABLE IF EXISTS mentions;

    CREATE TABLE mentions (
      messageId REFERENCES messages(id) ON DELETE CASCADE,
      mentionUuid STRING,
      start INTEGER,
      length INTEGER
    );

    CREATE INDEX mentions_uuid ON mentions (mentionUuid);

    INSERT INTO mentions (messageId, mentionUuid, start, length)
    ${t};

    -- Note: any changes to this trigger must be reflected in 
    -- Server.ts: enableMessageInsertTriggersAndBackfill
    CREATE TRIGGER messages_on_insert_insert_mentions AFTER INSERT ON messages
    BEGIN
      INSERT INTO mentions (messageId, mentionUuid, start, length)
      ${t} 
      AND messages.id = new.id;
    END;

    CREATE TRIGGER messages_on_update_update_mentions AFTER UPDATE ON messages
    BEGIN
      DELETE FROM mentions WHERE messageId = new.id;
      INSERT INTO mentions (messageId, mentionUuid, start, length)
      ${t} 
      AND messages.id = new.id;
    END;
  `)}function Re(e){e.exec(`CREATE TABLE kyberPreKeys(
      id STRING PRIMARY KEY NOT NULL,
      json TEXT NOT NULL,
      ourUuid STRING
        GENERATED ALWAYS AS (json_extract(json, '$.ourUuid'))
    );`),e.exec(`CREATE INDEX kyberPreKeys_ourUuid ON kyberPreKeys (ourUuid);`);let t=Date.now();e.exec(`UPDATE preKeys SET
      json = json_set(json, '$.createdAt', ${t});
    `)}function ze(e){e.exec(`CREATE INDEX messages_story_replies
      ON messages (storyId, received_at, sent_at)
      WHERE isStory IS 0;
    `)}t.Fn();function Be(e,n){return Ve(e,n,`kyberPreKeys`,t.Un`kyberPreKeys`,t.Un`createdAt`,t.Un`ourServiceId`),Ve(e,n,`signedPreKeys`,t.Un`signedPreKeys`,t.Un`created_at`,t.Un`ourServiceId`),n.info(`Done with deletions, starting vacuum...`),`vacuum`}function Ve(e,n,r,a,o,s){let c,l=e.prepare(`SELECT json FROM items WHERE id IS 'pni'`,{pluck:!0}).get();try{c=i.oi(JSON.parse(l??``).value,r)}catch(e){l?n.warn(`${r}: PNI found but did not parse`,t.co(e)):n.info(`${r}: Our PNI not found`);return}let u=e.prepare(t.Vn`SELECT count(*) FROM ${a};`[0],{pluck:!0}).get()??0;if(n.info(`${r}: Found ${u} total keys`),u<1e3)return;let[d,f]=t.Vn`SELECT count(*) from ${a} WHERE ${s} = ${c}`,p=e.prepare(d,{pluck:!0}).get(f);n.info(`${r}: Found ${p} keys for PNI`),e.exec(t.Vn`
      ALTER TABLE ${a}
        ADD COLUMN createdAt NUMBER
          GENERATED ALWAYS AS (json_extract(json, '$.${o}'));

      CREATE INDEX ${a}_date
        ON ${a} (${s}, createdAt);
    `[0]),n.info(`${r}: Temporary index created`);let[m,h]=t.Vn`
    SELECT createdAt
    FROM ${a}
    WHERE
      createdAt IS NOT NULL AND
      ${s} = ${c}
    ORDER BY createdAt ASC
    LIMIT 1
    OFFSET 499
  `,g=e.prepare(m,{pluck:!0}).get(h);n.info(`${r}: Found 500th-oldest timestamp: ${g}`);let[_,v]=t.Vn`
    SELECT createdAt
    FROM ${a}
    WHERE
      createdAt IS NOT NULL AND
      ${s} = ${c}
    ORDER BY createdAt DESC
    LIMIT 1
    OFFSET 499
  `,y=e.prepare(_,{pluck:!0}).get(v);n.info(`${r}: Found 500th-newest timestamp: ${y}`);let b,[x,S]=t.Vn`
    DELETE FROM ${a}
    WHERE
      createdAt IS NOT NULL AND
      createdAt > ${g??null} AND
      createdAt < ${y??null} AND
      ${s} = ${c}
    LIMIT 10000;
  `,ee=e.prepare(x);do b=ee.run(S),n.info(`${r}: Deleted ${b.changes} keys`);while(b.changes>0);n.info(`${r}: Delete is complete!`);let[te,C]=t.Vn`
    SELECT count(*)
    FROM ${a}
    WHERE ${s} = ${c};
  `,ne=e.prepare(te,{pluck:!0}).get(C);n.info(`${r}: Found ${ne} keys for PNI after delete`),e.exec(t.Vn`
      DROP INDEX ${a}_date;
      ALTER TABLE ${a} DROP COLUMN createdAt;
    `[0])}t.Fn();function He(e,n,r){r>=88||(Ve(e,n,`(cleanup)/kyberPreKeys`,t.Un`kyberPreKeys`,t.Un`createdAt`,t.Un`ourUuid`),Ve(e,n,`(cleanup)/preKeys`,t.Un`preKeys`,t.Un`createdAt`,t.Un`ourUuid`),Ve(e,n,`(cleanup)/signedPreKeys`,t.Un`signedPreKeys`,t.Un`created_at`,t.Un`ourUuid`))}i.ni(),i.nr(),t.Ba();const{omit:T}=h.default;function Ue(e,t){let n=`
    SELECT messages.id, bodyRanges.value ->> 'mentionAci' as mentionAci,
      bodyRanges.value ->> 'start' as start,
      bodyRanges.value ->> 'length' as length
    FROM messages, json_each(messages.json ->> 'bodyRanges') as bodyRanges
    WHERE bodyRanges.value ->> 'mentionAci' IS NOT NULL
  `;e.exec(`
    --
    -- conversations
    --

    DROP INDEX conversations_uuid;

    ALTER TABLE conversations
      RENAME COLUMN uuid TO serviceId;

    -- See: updateToSchemaVersion20
    CREATE INDEX conversations_serviceId ON conversations(serviceId);

    --
    -- sessions
    --

    ALTER TABLE sessions
      RENAME COLUMN ourUuid TO ourServiceId;
    ALTER TABLE sessions
      RENAME COLUMN uuid TO serviceId;

    --
    -- messages
    --

    DROP INDEX messages_sourceUuid;
    DROP INDEX messages_preview;
    DROP INDEX messages_preview_without_story;
    DROP INDEX messages_activity;

    ALTER TABLE messages
      DROP COLUMN isGroupLeaveEventFromOther;
    ALTER TABLE messages
      DROP COLUMN isGroupLeaveEvent;

    ALTER TABLE messages
      RENAME COLUMN sourceUuid TO sourceServiceId;

    -- See: updateToSchemaVersion47
    ALTER TABLE messages
      ADD COLUMN isGroupLeaveEvent INTEGER
      GENERATED ALWAYS AS (
        type IS 'group-v2-change' AND
        json_array_length(json_extract(json, '$.groupV2Change.details')) IS 1 AND
        json_extract(json, '$.groupV2Change.details[0].type') IS 'member-remove' AND
        json_extract(json, '$.groupV2Change.from') IS NOT NULL AND
        json_extract(json, '$.groupV2Change.from') IS json_extract(json, '$.groupV2Change.details[0].aci')
      );

    ALTER TABLE messages
      ADD COLUMN isGroupLeaveEventFromOther INTEGER
      GENERATED ALWAYS AS (
        isGroupLeaveEvent IS 1
        AND
        isChangeCreatedByUs IS 0
      );

    -- See: updateToSchemaVersion25
    CREATE INDEX messages_sourceServiceId on messages(sourceServiceId);

    -- See: updateToSchemaVersion81
    CREATE INDEX messages_preview ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther,
       received_at, sent_at);
    CREATE INDEX messages_preview_without_story ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther,
       received_at, sent_at) WHERE storyId IS NULL;
    CREATE INDEX messages_activity ON messages
      (conversationId, shouldAffectActivity, isTimerChangeFromSync,
       isGroupLeaveEventFromOther, received_at, sent_at);

    --
    -- reactions
    --

    DROP INDEX reaction_identifier;

    ALTER TABLE reactions
      RENAME COLUMN targetAuthorUuid TO targetAuthorAci;

    -- See: updateToSchemaVersion29
    CREATE INDEX reaction_identifier ON reactions (
      emoji,
      targetAuthorAci,
      targetTimestamp
    );

    --
    -- unprocessed
    --

    ALTER TABLE unprocessed
      RENAME COLUMN sourceUuid TO sourceServiceId;

    --
    -- sendLogRecipients
    --

    DROP INDEX sendLogRecipientsByRecipient;

    ALTER TABLE sendLogRecipients
      RENAME COLUMN recipientUuid TO recipientServiceId;

    -- See: updateToSchemaVersion37
    CREATE INDEX sendLogRecipientsByRecipient
      ON sendLogRecipients (recipientServiceId, deviceId);

    --
    -- storyDistributionMembers
    --

    ALTER TABLE storyDistributionMembers
      RENAME COLUMN uuid TO serviceId;

    --
    -- mentions
    --

    DROP TRIGGER messages_on_update;
    DROP TRIGGER messages_on_insert_insert_mentions;
    DROP TRIGGER messages_on_update_update_mentions;
    DROP INDEX mentions_uuid;

    ALTER TABLE mentions
      RENAME COLUMN mentionUuid TO mentionAci;

    -- See: updateToSchemaVersion84
    CREATE INDEX mentions_aci ON mentions (mentionAci);

    --
    -- preKeys
    --

    DROP INDEX preKeys_ourUuid;
    DROP INDEX signedPreKeys_ourUuid;
    DROP INDEX kyberPreKeys_ourUuid;

    ALTER TABLE preKeys
      RENAME COLUMN ourUuid TO ourServiceId;
    ALTER TABLE signedPreKeys
      RENAME COLUMN ourUuid TO ourServiceId;
    ALTER TABLE kyberPreKeys
      RENAME COLUMN ourUuid TO ourServiceId;

    -- See: updateToSchemaVersion64
    CREATE INDEX preKeys_ourServiceId ON preKeys (ourServiceId);
    CREATE INDEX signedPreKeys_ourServiceId ON signedPreKeys (ourServiceId);
    CREATE INDEX kyberPreKeys_ourServiceId ON kyberPreKeys (ourServiceId);
  `);let{identifierToServiceId:r}=We(e,t),i=Ge(e,t);Ke(e,i,t),qe(e,t),Je(e,`preKeys`,i,t),Je(e,`signedPreKeys`,i,t),Je(e,`kyberPreKeys`,i,t),Ye(e,r,t),e.exec(`
    -- See: updateToSchemaVersion45
    CREATE TRIGGER messages_on_update AFTER UPDATE ON messages
    WHEN
      (new.body IS NULL OR old.body IS NOT new.body) AND
       new.isViewOnce IS NOT 1 AND new.storyId IS NULL
    BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
      INSERT INTO messages_fts
        (rowid, body)
      VALUES
        (new.rowid, new.body);
    END;

    -- See: updateToSchemaVersion84
    CREATE TRIGGER messages_on_insert_insert_mentions AFTER INSERT ON messages
    BEGIN
      INSERT INTO mentions (messageId, mentionAci, start, length)
      ${n}
      AND messages.id = new.id;
    END;

    CREATE TRIGGER messages_on_update_update_mentions AFTER UPDATE ON messages
    BEGIN
      DELETE FROM mentions WHERE messageId = new.id;
      INSERT INTO mentions (messageId, mentionAci, start, length)
      ${n}
      AND messages.id = new.id;
    END;
  `)}function We(e,n){let r=e.prepare(`SELECT id, e164, serviceId, json FROM conversations`).all(),a=e.prepare(`UPDATE conversations SET json = $json WHERE id IS $id`);n.info(`updating ${r.length} conversations`);let o=new Map;for(let{id:e,e164:t,serviceId:a}of r){if(!a)continue;let r=i.si(a,`legacyConvo.serviceId`,n);o.set(e,r),t&&o.set(t,r),o.set(r,r)}for(let{id:e,json:s}of r)try{let{uuid:r,pni:c,bannedMembersV2:l,membersV2:u,pendingAdminApprovalV2:d,pendingMembersV2:f,lastMessageBodyRanges:p,senderKeyInfo:m,...h}=JSON.parse(s),g={...h,serviceId:i.si(r,`legacyConvo.serviceId`,n),pni:Qe(c,`legacyConvo.pni`,n),bannedMembersV2:l?.map(({uuid:e,...t})=>({...t,serviceId:i.si(e,`legacyConvo.bannedMembersV2`,n)})),membersV2:u?.map(({uuid:e,...t})=>({...t,aci:i.rr(e,`legacyConvo.membersV2`,n)})),pendingAdminApprovalV2:d?.map(({uuid:e,...t})=>({...t,aci:i.rr(e,`legacyConvo.pendingAdminApprovalV2`,n)})),pendingMembersV2:f?.map(({uuid:e,...t})=>({...t,serviceId:i.si(e,`legacyConvo.pendingMembersV2`,n)})),lastMessageBodyRanges:$e(p,`lastMessageBodyRanges`,n),senderKeyInfo:m?{...m,memberDevices:m.memberDevices.map(({identifier:e,...t})=>{let r=o.get(e);if(!r){n.warn(`failed to resolve identifier ${e}`);return}return{...t,serviceId:r}}).filter(t.Va)}:void 0};a.run({id:e,json:JSON.stringify(g)})}catch(t){n.warn(`failed to parse convo ${e} json`,t);continue}return{identifierToServiceId:o}}function Ge(e,t){let n=e.prepare(`
    SELECT json
    FROM items
    WHERE id IS 'uuid_id'
  `,{pluck:!0}).get(),r=e.prepare(`
    SELECT json
    FROM items
    WHERE id IS 'pni'
  `,{pluck:!0}).get(),a;try{[a]=JSON.parse(n??``).value.split(`.`,2)}catch(e){n?t.warn(`failed to parse uuid_id item`,e):t.info(`Our UUID not found`)}let o;try{o=JSON.parse(r??``).value}catch(e){r?t.warn(`failed to parse pni item`,e):t.info(`Our PNI not found`)}let s=i.rr(a,`uuid_id`,t),c=Qe(o,`pni`,t),l=e.prepare(`
      SELECT id, json
      FROM items
      WHERE id IN ('identityKeyMap', 'registrationIdMap');
    `).all(),u=e.prepare(`UPDATE items SET json = $json WHERE id IS $id`);c&&u.run({id:`pni`,json:JSON.stringify({id:`pni`,value:c})});for(let{id:e,json:n}of l)try{let t=JSON.parse(n),r=a&&t.value[a];a&&s&&r&&(delete t.value[a],t.value[s]=r);let i=o&&t.value[o];o&&c&&i&&(delete t.value[o],t.value[c]=i),u.run({id:e,json:JSON.stringify(t)})}catch(n){t.warn(`failed to parse ${e} item`,n)}return{aci:s,pni:c,legacyAci:a,legacyPni:o}}function Ke(e,t,n){let r=e.prepare(`SELECT id, serviceId, ourServiceId, json FROM sessions`).all(),i=e.prepare(`
      UPDATE sessions
      SET id = $newId, serviceId = $newServiceId,
        ourServiceId = $newOurServiceId, json = $newJson
      WHERE id IS $id
    `);n.info(`updating ${r.length} sessions`);for(let{id:e,serviceId:a,ourServiceId:o,json:s}of r){let r=e.match(/^(.*):(.*)\.(.*)$/);if(!r){n.warn(`invalid session id ${e}`);continue}let c;try{c=JSON.parse(s)}catch(t){n.warn(`failed to parse session ${e}`,t);continue}let[,l,u,d]=r,f=`${Ze(l,t,n)}:${Ze(u,t,n)}.${d}`,p=Ze(a,t,n),m=Ze(o,t,n);if(!p||!m){n.warn(`failed to normalize session service ids`,a,o);continue}let h={...T(c,`uuid`,`ourUuid`),id:f,serviceId:p,ourServiceId:m};i.run({id:e,newId:f,newServiceId:p,newOurServiceId:m,newJson:JSON.stringify(h)})}}function qe(e,t){let n=1e4,r=e.prepare(`
    SELECT rowid, id, json
    FROM messages
    LIMIT $limit
    OFFSET $offset
  `),a=e.prepare(`
    UPDATE messages
    SET json = $json
    WHERE rowid = $rowid
  `);t.info(`updating messages`);let o=0;for(let e=0;;e+=n){let s=r.all({limit:n,offset:e});if(s.length===0)break;o+=s.length;for(let{rowid:e,id:n,json:r}of s)try{let n=JSON.parse(r),{sourceUuid:o,expirationTimerUpdate:s,reactions:c,storyReaction:l,storyReplyContext:u,editHistory:d,groupV2Change:f,...p}=n,m={...p,...T(Xe(n,`message`,t),`sourceUuid`),sourceServiceId:i.si(o,`sourceUuid`),expirationTimerUpdate:s?{...T(s,`sourceUuid`),sourceServiceId:i.si(s.sourceUuid,`expirationTimerUpdate.sourceUuid`)}:void 0,reactions:c?.map(e=>et(e)),storyReaction:l?et(l):void 0,storyReplyContext:u?{...T(u,`authorUuid`),authorAci:i.rr(u.authorUuid,`storyReplyContext.authorUuid`,t)}:void 0,editHistory:d?.map(e=>Xe(e,`editHistory`,t)),groupV2Change:f?{...f,details:f.details?.map(e=>nt(e,t))}:void 0};a.run({rowid:e,json:JSON.stringify(m)})}catch(e){t.warn(`failed to parse message ${n} json`,e)}}t.info(`updated ${o} messages`)}function Je(e,t,n,r){let i=e.prepare(`SELECT id, json FROM ${t}`).all(),a=e.prepare(`
    UPDATE ${t}
    SET id = $newId, json = $newJson
    WHERE id = $id
  `);r.info(`updating ${i.length} ${t}`);for(let{id:e,json:o}of i){let i=e.match(/^(.*):(.*)$/);if(!i){r.warn(`invalid ${t} id ${e}`);continue}let s;try{s=JSON.parse(o)}catch(n){r.warn(`failed to parse ${t} ${e}`,n);continue}let[,c,l]=i,u=Ze(c,n,r),d=`${u}:${l}`,f={...T(s,`ourUuid`),id:d,ourServiceId:u};a.run({id:e,newId:d,newJson:JSON.stringify(f)})}}function Ye(e,t,n){let r=e.prepare(`SELECT id, queueType, data FROM jobs`).all(),a=e.prepare(`UPDATE jobs SET data = $data WHERE id IS $id`),o=0;for(let{id:e,queueType:s,data:c}of r)try{let r=JSON.parse(c),l;if(s===`conversation`){let e=r,t;e.type===`DeleteStoryForEveryone`?t={...e,updatedStoryRecipients:e.updatedStoryRecipients.map(({destinationUuid:e,legacyDestinationUuid:t,destinationAci:r,destinationPni:a,...o})=>({...o,destinationServiceId:i.si(e||r||a||t,`DeleteStoryForEveryone`,n)}))}:e.type===`ResendRequest`?t={...T(e,`senderUuid`),senderAci:i.rr(e.senderUuid,`ResendRequest`,n)}:e.type===`Receipts`&&(t={...e,receipts:e.receipts.map(({senderUuid:e,...t})=>({...t,senderAci:i.rr(e,`Receipts`,n)}))}),l=t}else if(s===`read sync`){let e=r;l={...e,readSyncs:e.readSyncs.map(({senderUuid:e,...t})=>({...t,senderAci:i.rr(e,`read sync`)}))}}else if(s===`view sync`){let e=r;l={...e,viewSyncs:e.viewSyncs.map(({senderUuid:e,...t})=>({...t,senderAci:i.rr(e,`read sync`)}))}}else if(s===`view once open sync`){let e=r;l={...e,viewOnceOpens:e.viewOnceOpens.map(({senderUuid:e,...t})=>({...t,senderAci:i.rr(e,`read sync`)}))}}else if(s===`single proto`){let{identifier:i,...a}=r,o=t.get(i);if(!o){n.warn(`failed to resolve identifier ${i} for job ${e}/${s}`);continue}l={...a,serviceId:o}}l!==void 0&&(o+=1,a.run({id:e,data:JSON.stringify(l)}))}catch(t){n.warn(`failed to migrate job ${e}/${s} json`,t)}n.info(`updated ${o} jobs`)}function Xe({bodyRanges:e,quote:t,...n},r,a){return{...n,bodyRanges:e?$e(e,`${r}.bodyRanges`,a):void 0,quote:t?{...t,authorAci:i.rr(t.authorUuid,`${r}.quote.authorUuid`,a),bodyRanges:t.bodyRanges?$e(t.bodyRanges,`${r}.quote.bodyRanges`,a):void 0}:void 0}}function Ze(e,{legacyAci:t,legacyPni:n,aci:r,pni:a},o){if(e!=null)return e===t?r:e===n?a:i.si(e,`migrateServiceId(${e})`,o)}function Qe(e,t,n){if(e!=null)return e.toLowerCase().startsWith(`pni:`)?i.oi(e,t,n):i.oi(`PNI:${e}`,t,n)}function $e(e,t,n){if(e!=null)return e?.map(({mentionUuid:e,...r})=>({...r,mentionAci:i.rr(e,t,n)}))}function et(e){return T(e,`targetAuthorUuid`)}const tt=new Set([`pending-add-one`,`pending-remove-one`]);function nt({type:e,uuid:t,...n},r){let a,o;return tt.has(e)?o=i.si(t,`migrateGroupChange(${e})`,r):a=i.rr(t,`migrateGroupChange(${e})`,r),{...n,type:e,aci:a,serviceId:o}}t.Fn(),i.kt(),t.oa(),t.ja();const{isObject:rt}=h.default;function it(e){if(e.callMode===i.mt.Direct||e.callMode===i.mt.Group)return e;if(Object.hasOwn(e,`wasIncoming`)&&Object.hasOwn(e,`wasVideoCall`))return{callMode:i.mt.Direct,...e};if(Object.hasOwn(e,`eraId`)&&Object.hasOwn(e,`startedTime`))return{callMode:i.mt.Group,...e};throw Error(`Could not determine call mode`)}function at(e,n){return e.type===`private`?e.serviceId==null?(n.warn(`Private conversation (${e.id}) was missing serviceId (discoveredUnregisteredAt: ${e.discoveredUnregisteredAt})`),e.id):(t.ca(i.pi(e.serviceId),`ACI must exist for direct chat`),e.serviceId):(t.ca(e.groupId!=null,`groupId must exist for group chat`),e.groupId)}function ot(e,r,a,o,s){let c=it(o),{callMode:l}=c,u,d,f,m,h,g=null;t.ca(l!=null,`mode must exist`);let _=a.timestamp??a.sent_at??a.received_at_ms??0;if(l===i.mt.Direct)u=c.callId??t.G(),d=c.wasVideoCall?i.gt.Video:i.gt.Audio,f=c.wasIncoming?i.dt.Incoming:i.dt.Outgoing,m=c.acceptedTime==null?c.wasDeclined?i.vt.Declined:i.vt.Missed:i.vt.Accepted,h=c.acceptedTime??c.endedTime??_;else if(l===i.mt.Group)u=(0,p.callIdFromEra)(c.eraId).toString(),d=i.gt.Group,f=c.creatorUuid===e?i.dt.Outgoing:i.dt.Incoming,m=i.yt.GenericGroupCall,h=c.startedTime??_,g=c.creatorUuid;else throw n.p(l);let v=t.Ra(i.Tt,{callId:u,peerId:r,ringerId:g,mode:l,type:d,direction:f,status:m,timestamp:h,startedById:null,endedTimestamp:null});if(v.success)return v.data;throw s.error(`convertLegacyCallDetails: Could not convert ${l} call`,v.error.toString()),Error(`Failed to convert legacy ${l} call details`)}function st(e,n){let r=_(e),[i]=t.Vn`
    -- This table may have already existed from migration 87
    CREATE TABLE IF NOT EXISTS callsHistory (
      callId TEXT PRIMARY KEY,
      peerId TEXT NOT NULL, -- conversation id (legacy) | uuid | groupId | roomId
      ringerId TEXT DEFAULT NULL, -- ringer uuid
      mode TEXT NOT NULL, -- enum "Direct" | "Group"
      type TEXT NOT NULL, -- enum "Audio" | "Video" | "Group"
      direction TEXT NOT NULL, -- enum "Incoming" | "Outgoing
      -- Direct: enum "Pending" | "Missed" | "Accepted" | "Deleted"
      -- Group: enum "GenericGroupCall" | "OutgoingRing" | "Ringing" | "Joined" | "Missed" | "Declined" | "Accepted" | "Deleted"
      status TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      UNIQUE (callId, peerId) ON CONFLICT FAIL
    );

    -- Update peerId to be uuid or groupId
    UPDATE callsHistory
      SET peerId = (
        SELECT
          CASE
            WHEN conversations.type = 'private' THEN conversations.serviceId
            WHEN conversations.type = 'group' THEN conversations.groupId
          END
        FROM conversations
        WHERE callsHistory.peerId IS conversations.id
          AND callsHistory.peerId IS NOT conversations.serviceId
      )
      WHERE EXISTS (
        SELECT 1
        FROM conversations
        WHERE callsHistory.peerId IS conversations.id
          AND callsHistory.peerId IS NOT conversations.serviceId
      );

    CREATE INDEX IF NOT EXISTS callsHistory_order on callsHistory (timestamp DESC);
    CREATE INDEX IF NOT EXISTS callsHistory_byConversation ON callsHistory (peerId);
    -- For 'getCallHistoryGroupData':
    -- This index should target the subqueries for 'possible_parent' and 'possible_children'
    CREATE INDEX IF NOT EXISTS callsHistory_callAndGroupInfo_optimize on callsHistory (
      direction,
      peerId,
      timestamp DESC,
      status
    );
  `;e.exec(i);let[a]=t.Vn`
    SELECT
      messages.json AS messageJson,
      conversations.id AS conversationId,
      conversations.json AS conversationJson
    FROM messages
    LEFT JOIN conversations ON conversations.id = messages.conversationId
    WHERE messages.type = 'call-history'
    -- Some of these messages were already migrated
    AND messages.json->'callHistoryDetails' IS NOT NULL
    -- Sort from oldest to newest, so that newer messages can overwrite older
    ORDER BY messages.received_at ASC, messages.sent_at ASC;
  `,o=e.prepare(a).all();for(let i of o){let{messageJson:a,conversationId:o,conversationJson:s}=i,c=t.In(a),l=t.In(s);if(!rt(l)){n.warn(`Private conversation (${o}) has non-object json column`);continue}let u=c.callHistoryDetails,d=ot(r,at(l,n),c,u,n),[f,p]=t.Vn`
      -- Using 'OR REPLACE' because in some earlier versions of call history
      -- we had a bug where we would insert duplicate call history entries
      -- for the same callId and peerId.
      -- We're assuming here that the latest call history entry is the most
      -- accurate.
      INSERT OR REPLACE INTO callsHistory (
        callId,
        peerId,
        ringerId,
        mode,
        type,
        direction,
        status,
        timestamp
      ) VALUES (
        ${d.callId},
        ${d.peerId},
        ${d.ringerId},
        ${d.mode},
        ${d.type},
        ${d.direction},
        ${d.status},
        ${d.timestamp}
      )
    `;e.prepare(f).run(p);let m=c.id;t.ca(m!=null,`message.id must exist`);let[h,g]=t.Vn`
      UPDATE messages
      SET json = JSON_PATCH(json, ${JSON.stringify({callHistoryDetails:null,callId:d.callId})})
      WHERE id = ${m}
    `;e.prepare(h).run(g)}let[s]=t.Vn`
    DROP INDEX IF EXISTS messages_call;
  `;e.exec(s);try{let[n]=t.Vn`
      ALTER TABLE messages
        DROP COLUMN callMode;
    `;e.exec(n)}catch(e){if(!e.message.includes(`no such column: "callMode"`))throw e}try{let[n]=t.Vn`
      ALTER TABLE messages
        DROP COLUMN callId;
    `;e.exec(n)}catch(e){if(!e.message.includes(`no such column: "callId"`))throw e}let[c]=t.Vn`
    ALTER TABLE messages
      ADD COLUMN callId TEXT
      GENERATED ALWAYS AS (
        json_extract(json, '$.callId')
      );
    -- Optimize getCallHistoryMessageByCallId
    CREATE INDEX messages_call ON messages
      (conversationId, type, callId);

    CREATE INDEX messages_callHistory_readStatus ON messages
      (type, readStatus)
      WHERE type IS 'call-history';
  `;e.exec(c)}t.Wi(),t.Ni();var ct=t.F();t.P(),t.Fn();function lt(e,n){let r=0,[i,a]=t.Vn`
      UPDATE messages
      SET json = json_remove(json, '$.storyReplyContext.attachment.screenshotData')
      WHERE isStory = 0

      /* we want to find all messages with a non-null storyId, but using string 
      comparison (instead of a non-null check) here causes Sqlite to use the 
      storyId index */
      AND storyId > '0' 

      AND json->'$.storyReplyContext.attachment.screenshotData' IS NOT NULL;
  `;r=e.prepare(i).run(a).changes,n.info(`removed screenshotData from ${r} message${r>1?`s`:``}`)}t.Fn(),i.ni(),t.oo();function ut(e,n){e.exec(`
    --- First, prekeys
    DROP INDEX preKeys_ourServiceId;

    ALTER TABLE preKeys
      DROP COLUMN ourServiceId;
    ALTER TABLE preKeys
      ADD COLUMN ourServiceId NUMBER
      GENERATED ALWAYS AS (json_extract(json, '$.ourServiceId'));

    CREATE INDEX preKeys_ourServiceId ON preKeys (ourServiceId);

    -- Second, kyber prekeys

    DROP INDEX kyberPreKeys_ourServiceId;

    ALTER TABLE kyberPreKeys
      DROP COLUMN ourServiceId;
    ALTER TABLE kyberPreKeys
      ADD COLUMN ourServiceId NUMBER
      GENERATED ALWAYS AS (json_extract(json, '$.ourServiceId'));

    CREATE INDEX kyberPreKeys_ourServiceId ON kyberPreKeys (ourServiceId);

    -- Finally, signed prekeys

    DROP INDEX signedPreKeys_ourServiceId;

    ALTER TABLE signedPreKeys
      DROP COLUMN ourServiceId;
    ALTER TABLE signedPreKeys
      ADD COLUMN ourServiceId NUMBER
      GENERATED ALWAYS AS (json_extract(json, '$.ourServiceId'));

    CREATE INDEX signedPreKeys_ourServiceId ON signedPreKeys (ourServiceId);
  `);let r=e.prepare(`SELECT count(*) FROM preKeys;`,{pluck:!0}).get()??0;if(n.info(`Found ${r} keys`),r<1e3)return;let a,o=e.prepare(`SELECT json FROM items WHERE id IS 'pni'`,{pluck:!0}).get();try{a=i.oi(JSON.parse(o??``).value,`updateToSchemaVersion91`)}catch(e){o?n.warn(`PNI found but did not parse`,t.co(e)):n.info(`Our PNI not found`);return}let[s,c]=t.Vn`SELECT count(*) from preKeys WHERE ourServiceId = ${a}`,l=e.prepare(s,{pluck:!0}).get(c);n.info(`Found ${l} preKeys for PNI`),e.exec(`
    ALTER TABLE preKeys
      ADD COLUMN createdAt NUMBER
        GENERATED ALWAYS AS (json_extract(json, '$.createdAt'));

    CREATE INDEX preKeys_date
      ON preKeys (ourServiceId, createdAt);
  `),n.info(`Temporary index created`);let[u,d]=t.Vn`
    SELECT createdAt
    FROM preKeys
    WHERE
      createdAt IS NOT NULL AND
      ourServiceId = ${a}
    ORDER BY createdAt ASC
    LIMIT 1
    OFFSET 499
  `,f=e.prepare(u,{pluck:!0}).get(d);n.info(`Found 500th-oldest timestamp: ${f}`);let[p,m]=t.Vn`
    SELECT createdAt
    FROM preKeys
    WHERE
      createdAt IS NOT NULL AND
      ourServiceId = ${a}
    ORDER BY createdAt DESC
    LIMIT 1
    OFFSET 499
  `,h=e.prepare(p,{pluck:!0}).get(m);n.info(`Found 500th-newest timestamp: ${h}`);let g,[_,v]=t.Vn`
    DELETE FROM preKeys
    WHERE rowid IN (
      SELECT rowid FROM preKeys
      WHERE
        createdAt IS NOT NULL AND
        createdAt > ${f??null} AND
        createdAt < ${h??null} AND
        ourServiceId = ${a}
      LIMIT 10000
    );
  `,y=e.prepare(_);do g=y.run(v),n.info(`Deleted ${g.changes} items`);while(g.changes>0);n.info(`Delete is complete!`);let[b,x]=t.Vn`
    SELECT count(*)
    FROM preKeys
    WHERE ourServiceId = ${a};
  `,S=e.prepare(b,{pluck:!0}).get(x);n.info(`Found ${S} preKeys for PNI after delete`),e.exec(`
    DROP INDEX preKeys_date;
    ALTER TABLE preKeys DROP COLUMN createdAt;
  `)}function dt(){}function ft(){}function pt(){}i.ni(),i.nr();function mt(e,t){let n=ht(e,t);if(!n){t.info(`not running, pni is normalized`);return}e.prepare(`
      UPDATE conversations
      SET json = json_set(json, '$.pni', $pni)
      WHERE serviceId IS $aci
    `).run({aci:n.aci,pni:n.pni}),gt(e,`preKeys`,n,t),gt(e,`signedPreKeys`,n,t),gt(e,`kyberPreKeys`,n,t)}function ht(e,t){let n=e.prepare(`
    SELECT json
    FROM items
    WHERE id IS 'uuid_id'
  `,{pluck:!0}).get(),r=e.prepare(`
    SELECT json
    FROM items
    WHERE id IS 'pni'
  `,{pluck:!0}).get(),a;try{[a]=JSON.parse(n??``).value.split(`.`,2)}catch(e){n?t.warn(`failed to parse uuid_id item`,e):t.info(`Our ACI not found`)}if(!a)return;let o;try{o=JSON.parse(r??``).value}catch(e){r?t.warn(`failed to parse pni item`,e):t.info(`Our PNI not found`)}if(!o)return;let s=_t(o,`pni`,t);if(!s||s===o)return;let c=e.prepare(`
      SELECT id, json
      FROM items
      WHERE id IN ('identityKeyMap', 'registrationIdMap');
    `).all(),l=e.prepare(`UPDATE items SET json = $json WHERE id IS $id`);l.run({id:`pni`,json:JSON.stringify({id:`pni`,value:s})});for(let{id:e,json:n}of c)try{let t=JSON.parse(n),r=t.value[o];r&&(delete t.value[o],t.value[s]=r),l.run({id:e,json:JSON.stringify(t)})}catch(n){t.warn(`failed to parse ${e} item`,n)}return{aci:i.rr(a,`uuid_id`,t),pni:s,legacyPni:o}}function gt(e,t,{legacyPni:n,pni:r},i){let a=e.prepare(`SELECT id, json FROM ${t} WHERE ourServiceId IS $legacyPni`).all({legacyPni:n}),o=e.prepare(`
    UPDATE ${t}
    SET id = $newId, json = $newJson
    WHERE id = $id
  `);i.info(`updating ${a.length} ${t}`);for(let{id:e,json:s}of a){let a=e.match(/^(.*):(.*)$/);if(!a){i.warn(`invalid ${t} id ${e}`);continue}let c;try{c=JSON.parse(s)}catch(n){i.warn(`failed to parse ${t} ${e}`,n);continue}let[,l,u]=a;if(l!==n){i.warn(`unexpected ourServiceId`,l,n);continue}let d=`${r}:${u}`,f={...c,id:d,ourServiceId:r};o.run({id:e,newId:d,newJson:JSON.stringify(f)})}}function _t(e,t,n){if(e!=null)return e.toLowerCase().startsWith(`pni:`)?i.oi(e,t,n):i.oi(`PNI:${e}`,t,n)}function vt(e){e.exec(`
    INSERT INTO messages_fts(messages_fts) VALUES ('optimize');
  `)}function yt(e){e.exec(`
    ALTER TABLE reactions ADD COLUMN timestamp NUMBER;

    CREATE INDEX reactions_byTimestamp
    ON reactions
    (fromId, timestamp);
  `)}function bt(e){e.exec(`
    UPDATE conversations
    SET json = json_remove(
      json_insert(
        json,
        '$.sharingPhoneNumber',
        iif(
          json ->> '$.notSharingPhoneNumber',
          -- We flip the value from false to true, and vice versa
          json('false'),
          json('true')
        )
      ),
      '$.notSharingPhoneNumber'
    )
    -- Default value of '$.notSharingPhoneNumber' is true and
    -- the default value of '$.sharingPhoneNumber' is false so we don't have
    -- to do anything if the field wasn't present.
    WHERE json ->> '$.notSharingPhoneNumber' IS NOT NULL;
  `)}i.it(),i.T(),t.oa(),t.Fn();const xt=t.Hn(i.rt.Unread),St=t.Hn(i.rt.Read),Ct=t.Hn(i.w.Unseen);function wt(e){let[n]=t.Vn`
    SELECT id
    FROM messages
    WHERE messages.type = 'call-history'
      AND messages.readStatus IS ${xt}
  `,r=e.prepare(n).all();for(let n of r){let{id:r}=n;t.ca(r!=null,`message id must exist`);let[a,o]=t.Vn`
      UPDATE messages
      SET
        json = JSON_PATCH(json, ${JSON.stringify({readStatus:i.rt.Read,seenStatus:i.w.Unseen})}),
        readStatus = ${St},
        seenStatus = ${Ct}
      WHERE id = ${r}
    `;e.prepare(a).run(o)}}t.Fn();function Tt(e){let[n]=t.Vn`
    CREATE TABLE callLinks (
      roomId TEXT NOT NULL PRIMARY KEY,
      rootKey BLOB NOT NULL,
      adminKey BLOB,
      name TEXT NOT NULL,
      -- Enum which stores CallLinkRestrictions from ringrtc
      restrictions INTEGER NOT NULL,
      revoked INTEGER NOT NULL,
      expiration INTEGER
    ) STRICT;
  `;e.exec(n)}t.Fn();function Et(e,n){let r=_(e);if(r==null){n.info(`not linked`);return}let[i,a]=t.Vn`
    SELECT id FROM conversations
    WHERE serviceId IS ${r}
  `,o=e.prepare(i,{pluck:!0}).get(a);if(o==null){n.error(`no conversation`);return}let[s,c]=t.Vn`
    DELETE FROM messages
    WHERE
      conversationId IS ${o} AND
      type IS 'conversation-merge'
  `,{changes:l}=e.prepare(s).run(c);l!==0&&n.warn(`removed ${l} self merges`)}t.Fn();function Dt(e){let n=t.Un`
    type IS NULL
    OR
    type NOT IN (
      'change-number-notification',
      'contact-removed-notification',
      'conversation-merge',
      'group-v1-migration',
      'keychange',
      'message-history-unsynced',
      'profile-change',
      'story',
      'universal-timer-notification',
      'verified-change'
    )
    AND NOT (
      type IS 'message-request-response-event'
      AND json_extract(json, '$.messageRequestResponseEvent') IN ('ACCEPT', 'BLOCK', 'UNBLOCK')
    )
  `,[r]=t.Vn`
    --- These will be re-added below
    DROP INDEX messages_preview;
    DROP INDEX messages_preview_without_story;
    DROP INDEX messages_activity;
    DROP INDEX message_user_initiated;

    --- These will also be re-added below
    ALTER TABLE messages DROP COLUMN shouldAffectActivity;
    ALTER TABLE messages DROP COLUMN shouldAffectPreview;

    --- (change: added message-request-response-event->ACCEPT/BLOCK/UNBLOCK)
    ALTER TABLE messages
      ADD COLUMN shouldAffectPreview INTEGER
      GENERATED ALWAYS AS (${n});
    ALTER TABLE messages
      ADD COLUMN shouldAffectActivity INTEGER
      GENERATED ALWAYS AS (${n});

    --- From migration 88
    CREATE INDEX messages_preview ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther,
       received_at, sent_at);

    --- From migration 88
    CREATE INDEX messages_preview_without_story ON messages
      (conversationId, shouldAffectPreview, isGroupLeaveEventFromOther,
       received_at, sent_at) WHERE storyId IS NULL;

    --- From migration 88
    CREATE INDEX messages_activity ON messages
      (conversationId, shouldAffectActivity, isTimerChangeFromSync,
       isGroupLeaveEventFromOther, received_at, sent_at);

    --- From migration 81
    CREATE INDEX message_user_initiated ON messages (conversationId, isUserInitiatedMessage);
  `;e.exec(r)}t.pn(),t.Fn(),t.xn(),t.ja(),t.Sa(),t.qn();const Ot=t.ko({attachment:t.ko({size:t.Oo(),contentType:t.va}).passthrough(),attachmentType:t.mn,ciphertextSize:t.Oo(),contentType:t.va,digest:t.Mo(),isManualDownload:t.xo().optional(),messageId:t.Mo(),messageIdForLogging:t.Mo().optional(),receivedAt:t.Oo(),sentAt:t.Oo(),size:t.Oo(),source:t.Eo(t.hn)}).and(t.Jn);function kt(e,n){let r=e.prepare(`
        SELECT id, timestamp, pending, json from attachment_downloads
      `).all();n.info(`loaded ${r.length} existing jobs`),e.exec(`
      CREATE TABLE tmp_attachment_downloads (
        messageId TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        attachmentType TEXT NOT NULL,
        digest TEXT NOT NULL,
        receivedAt INTEGER NOT NULL,
        sentAt INTEGER NOT NULL,
        contentType TEXT NOT NULL,
        size INTEGER NOT NULL,
        attachmentJson TEXT NOT NULL,
        active INTEGER NOT NULL,
        attempts INTEGER NOT NULL,
        retryAfter INTEGER,
        lastAttemptTimestamp INTEGER,

        PRIMARY KEY (messageId, attachmentType, digest)
      ) STRICT;
  `),e.exec(`DROP TABLE attachment_downloads;`),e.exec(`ALTER TABLE tmp_attachment_downloads RENAME TO attachment_downloads;`),e.exec(`
    CREATE INDEX attachment_downloads_active_receivedAt
      ON attachment_downloads (
        active, receivedAt
    );
  `),e.exec(`
    CREATE INDEX attachment_downloads_active_messageId
      ON attachment_downloads (
        active, messageId
    );
  `),e.exec(`
    CREATE INDEX attachment_downloads_messageId
      ON attachment_downloads (
        messageId
    );
  `);let i=[];for(let e of r)try{let n=t.In(e.json??``),r=t.Na(Ot,{messageId:n.messageId,attachmentType:n.type,attachment:n.attachment,receivedAt:n.timestamp??Date.now(),sentAt:n.timestamp??Date.now(),digest:n.attachment?.digest,contentType:n.attachment?.contentType,size:n.attachment?.size,active:!1,attempts:n.attempts??0,retryAfter:null,lastAttemptTimestamp:null,source:t.hn.STANDARD,ciphertextSize:0});i.push(r)}catch{n.warn(`unable to transfer job ${e.id} to new table; invalid data`)}let a=0;if(i.length){n.info(`transferring ${i.length} rows`);for(let r of i){let[i,o]=t.Vn`
        INSERT INTO attachment_downloads
          (
            messageId,
            attachmentType,
            receivedAt,
            sentAt,
            digest,
            contentType,
            size,
            attachmentJson,
            active,
            attempts,
            retryAfter,
            lastAttemptTimestamp
          )
        VALUES
          (
            ${r.messageId},
            ${r.attachmentType},
            ${r.receivedAt},
            ${r.sentAt},
            ${r.digest},
            ${r.contentType},
            ${r.size},
            ${t.Ln(r.attachment)},
            ${+!!r.active},
            ${r.attempts},
            ${r.retryAfter},
            ${r.lastAttemptTimestamp}
          );
      `;try{e.prepare(i).run(o),a+=1}catch(e){n.error(`error when transferring row`,e)}}}n.info(`transferred ${a} rows, removed ${r.length-a}`)}t.ir(),t.Fn();function At(e){let[n]=t.Vn`
    DROP TABLE IF EXISTS groupSendCombinedEndorsement;
    DROP TABLE IF EXISTS groupSendMemberEndorsement;

    -- From GroupSendEndorsementsResponse->ReceivedEndorsements in libsignal
    -- this is the combined endorsement for all group members
    CREATE TABLE groupSendCombinedEndorsement (
      groupId TEXT NOT NULL PRIMARY KEY, -- Only one endorsement per group
      expiration INTEGER NOT NULL, -- Unix timestamp in seconds
      endorsement BLOB NOT NULL
    ) STRICT;

    -- From GroupSendEndorsementsResponse->ReceivedEndorsements in libsignal
    -- these are the individual endorsements for each group member
    CREATE TABLE groupSendMemberEndorsement (
      groupId TEXT NOT NULL,
      memberAci TEXT NOT NULL,
      expiration INTEGER NOT NULL, -- Unix timestamp in seconds
      endorsement BLOB NOT NULL,
      PRIMARY KEY (groupId, memberAci) -- Only one endorsement per group member
    ) STRICT;
  `;e.exec(n)}function jt(e){e.exec(`
    ALTER TABLE messages
      ADD COLUMN isAddressableMessage INTEGER
      GENERATED ALWAYS AS (
        type IS NULL
        OR
        type IN (
          'incoming',
          'outgoing'
        )
      );

    CREATE INDEX messages_by_date_addressable
      ON messages (
        conversationId, isAddressableMessage, received_at, sent_at
    );

    CREATE TABLE syncTasks(
      id TEXT PRIMARY KEY NOT NULL,
      attempts INTEGER NOT NULL,
      createdAt INTEGER NOT NULL,
      data TEXT NOT NULL,
      envelopeId TEXT NOT NULL,
      sentAt INTEGER NOT NULL,
      type TEXT NOT NULL
    ) STRICT;

    CREATE INDEX syncTasks_order ON syncTasks (
      createdAt, sentAt, id
    )
  `)}function Mt(e){e.exec(`
    CREATE TABLE attachment_backup_jobs (
      mediaName TEXT NOT NULL PRIMARY KEY,
      type TEXT NOT NULL,
      data TEXT NOT NULL,
      receivedAt INTEGER NOT NULL,

      -- job manager fields
      attempts INTEGER NOT NULL,
      active INTEGER NOT NULL,
      retryAfter INTEGER,
      lastAttemptTimestamp INTEGER
    ) STRICT;

    CREATE INDEX attachment_backup_jobs_receivedAt
      ON attachment_backup_jobs (
        receivedAt
    );

    CREATE INDEX attachment_backup_jobs_type_receivedAt
      ON attachment_backup_jobs (
        type, receivedAt
    );

    CREATE TABLE backup_cdn_object_metadata (
      mediaId TEXT NOT NULL PRIMARY KEY,
      cdnNumber INTEGER NOT NULL,
      sizeOnBackupCdn INTEGER
    ) STRICT;
  `)}function Nt(e){e.exec(`
    CREATE INDEX messages_by_date_addressable_nondisappearing
      ON messages (
        conversationId, isAddressableMessage, received_at, sent_at
    ) WHERE expireTimer IS NULL;
  `)}function Pt(e){e.exec(`
    CREATE INDEX reactions_messageId
      ON reactions (messageId);

    CREATE INDEX storyReads_storyId
      ON storyReads (storyId);
  `)}t.Fn();function Ft(e){let[n]=t.Vn`
    -- Fix: Query went from readStatus to seenStatus but index wasn't updated
    DROP INDEX IF EXISTS messages_callHistory_readStatus;
    DROP INDEX IF EXISTS messages_callHistory_seenStatus;
    CREATE INDEX messages_callHistory_seenStatus
      ON messages (type, seenStatus)
      WHERE type IS 'call-history';

    -- Update to index created in 89: add sent_at to make it covering, and where clause to make it smaller
    DROP INDEX IF EXISTS messages_call;
    CREATE INDEX messages_call ON messages
      (type, conversationId, callId, sent_at)
      WHERE type IS 'call-history';

    -- Update to index created in 89: add callId and peerId to make it covering
    DROP INDEX IF EXISTS callsHistory_order;
    CREATE INDEX callsHistory_order ON callsHistory
      (timestamp DESC, callId, peerId);

    -- Update to index created in 89: add timestamp for querying by order and callId to make it covering
    DROP INDEX IF EXISTS callsHistory_byConversation;
    DROP INDEX IF EXISTS callsHistory_byConversation_order;
    CREATE INDEX callsHistory_byConversation_order ON callsHistory (peerId, timestamp DESC, callId);

    -- Optimize markAllCallHistoryRead
    DROP INDEX IF EXISTS messages_callHistory_markReadBefore;
    CREATE INDEX messages_callHistory_markReadBefore
      ON messages (type, seenStatus, sent_at DESC)
      WHERE type IS 'call-history';

    -- Optimize markAllCallHistoryReadInConversation
    DROP INDEX IF EXISTS messages_callHistory_markReadByConversationBefore;
    CREATE INDEX messages_callHistory_markReadByConversationBefore
      ON messages (type, conversationId, seenStatus, sent_at DESC)
      WHERE type IS 'call-history';
  `;e.exec(n)}function It(e){e.exec(`
    ALTER TABLE stickers
      ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

    ALTER TABLE stickers
      ADD COLUMN localKey TEXT;

    ALTER TABLE stickers
      ADD COLUMN size INTEGER;
  `)}function Lt(e){e.exec(`
    CREATE INDEX edited_messages_messageId
      ON edited_messages(messageId);

    CREATE INDEX mentions_messageId
      ON mentions(messageId);
  `)}function Rt(e){e.exec(`
    CREATE INDEX messages_isStory
      ON messages(received_at, sent_at)
      WHERE isStory = 1;
  `)}function zt(e){e.exec(`
    DROP INDEX IF EXISTS callLinks_deleted;

    ALTER TABLE callLinks
      ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;

    CREATE INDEX callLinks_deleted
      ON callLinks (deleted, roomId);
  `)}function Bt(e){e.exec(`
    -- All future conversations will start from '1'
    ALTER TABLE conversations
      ADD COLUMN expireTimerVersion INTEGER NOT NULL DEFAULT 1;

    -- All current conversations will start from '2'
    UPDATE conversations SET expireTimerVersion = 2;
  `)}t.Fn(),i.kt();const Vt=t.Hn(i.ht.Missed),Ht=t.Hn(i.dt.Incoming);function Ut(e){let[n]=t.Vn`
    DROP INDEX IF EXISTS callsHistory_incoming_missed;

    CREATE INDEX callsHistory_incoming_missed
      ON callsHistory (callId, status, direction)
      WHERE status IS ${Vt}
        AND direction IS ${Ht};
  `;e.exec(n)}t.Fn();function Wt(e){let[n]=t.Vn`
    DROP INDEX IF EXISTS messages_callHistory_markReadBefore;
    CREATE INDEX messages_callHistory_markReadBefore
      ON messages (type, seenStatus, received_at DESC)
      WHERE type IS 'call-history';
  `;e.exec(n)}t.xn();function Gt(e){e.exec(`
    ALTER TABLE attachment_downloads
        ADD COLUMN source TEXT NOT NULL DEFAULT ${t.hn.STANDARD};

    ALTER TABLE attachment_downloads
        -- this default value will be overridden by getNextAttachmentDownloadJobs
        ADD COLUMN ciphertextSize INTEGER NOT NULL DEFAULT 0;
  `),e.exec(`
    CREATE INDEX attachment_downloads_source_ciphertextSize
        ON attachment_downloads (
            source, ciphertextSize
        );
  `)}function Kt(e){e.exec(`
    ALTER TABLE callLinks ADD COLUMN storageID TEXT;
    ALTER TABLE callLinks ADD COLUMN storageVersion INTEGER;
    ALTER TABLE callLinks ADD COLUMN storageUnknownFields BLOB;
    ALTER TABLE callLinks ADD COLUMN storageNeedsSync INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE callLinks ADD COLUMN deletedAt INTEGER;
  `),e.prepare(`
    UPDATE callLinks
      SET deletedAt = $deletedAt
      WHERE deleted = 1;
    `).run({deletedAt:new Date().getTime()})}function qt(e){e.exec(`
    CREATE INDEX attachment_downloads_active_source_receivedAt
        ON attachment_downloads (
            active, source, receivedAt
        );
  `)}function Jt(e){e.exec(`
    ALTER TABLE callsHistory
      ADD COLUMN startedById TEXT DEFAULT NULL;

    ALTER TABLE callsHistory
      ADD COLUMN endedTimestamp INTEGER DEFAULT NULL;
  `)}t.Qr();const{get:Yt,isFinite:Xt,isInteger:Zt,isString:Qt}=h.default;function $t(e){return ct.signal.proto.storage.RecordStructure.encode(e)}function en(e,t){let n=e.sessions||{},r=Object.values(n),i=r.find(e=>e?.indexInfo?.closed===-1),a;a=i?tn(i,t):null,r.sort((e,t)=>(t?.indexInfo?.closed||0)-(e?.indexInfo?.closed||0));let o=r.filter(e=>e?.indexInfo?.closed!==-1);if(o.length<r.length-1)throw Error(`toProtobuf: More than one open session!`);let s=[];if(o.forEach(e=>{s.push(tn(e,t))}),!a&&s.length===0)throw Error(`toProtobuf: Record had no sessions!`);return{currentSession:a,previousSessions:s}}function tn(e,t){let n=e.currentRatchet?.ephemeralKeyPair?.pubKey;if(!n)throw Error(`toProtobufSession: No sender base key!`);let r=e[n];if(!r)throw Error(`toProtobufSession: No matching chain found with senderBaseKey!`);if(r.chainType!==1)throw Error(`toProtobufSession: Expected sender chain type for senderChain, got ${r.chainType}`);let i=nn(r);i.senderRatchetKey=E(e,`currentRatchet.ephemeralKeyPair.pubKey`,33),i.senderRatchetKeyPrivate=E(e,`currentRatchet.ephemeralKeyPair.privKey`,32);let a=e.currentRatchet?.lastRemoteEphemeralKey;if(!a)throw Error(`toProtobufSession: No receiver base key!`);let o=e[a],s=[];if(o){let t=nn(o);if(o.chainType!==2)throw Error(`toProtobufSession: Expected receiver chain type for firstReceiverChain, got ${o.chainType}`);t.senderRatchetKey=E(e,`currentRatchet.lastRemoteEphemeralKey`,33),s.push(t)}return(e.oldRatchetList||[]).slice(0).sort((e,t)=>(t.added||0)-(e.added||0)).forEach(t=>{let n=t.ephemeralKey;if(!n)throw Error(`toProtobufSession: No base key for old receiver chain!`);let r=e[n];if(!r)throw Error(`toProtobufSession: No chain for old receiver chain base key!`);if(r.chainType!==2)throw Error(`toProtobufSession: Expected receiver chain type, got ${r.chainType}`);let i=nn(r);i.senderRatchetKey=E(t,`ephemeralKey`,33),s.push(i)}),{aliceBaseKey:E(e,`indexInfo.baseKey`,33),localIdentityPublic:t.identityKeyPublic,localRegistrationId:t.registrationId,previousCounter:D(e,`currentRatchet.previousCounter`)+1,remoteIdentityPublic:E(e,`indexInfo.remoteIdentityKey`,33),remoteRegistrationId:D(e,`registrationId`),rootKey:E(e,`currentRatchet.rootKey`,32),sessionVersion:3,pqRatchetState:null,needsRefresh:null,pendingPreKey:e.pendingPreKey?{baseKey:E(e,`pendingPreKey.baseKey`,33),signedPreKeyId:D(e,`pendingPreKey.signedKeyId`),preKeyId:e.pendingPreKey.preKeyId===void 0?null:D(e,`pendingPreKey.preKeyId`)}:null,senderChain:i,receiverChains:s}}function nn(e){let t=Object.entries(e.messageKeys||{});return{chainKey:{index:D(e,`chainKey.counter`)+1,key:e.chainKey?.key===void 0?null:E(e,`chainKey.key`,32)},messageKeys:t.map(e=>{let{cipherKey:t,macKey:n,iv:r}=rn(E(e,`1`,32));return{index:D(e,`0`)+1,cipherKey:t,macKey:n,iv:r}}),senderRatchetKey:null,senderRatchetKeyPrivate:null}}function rn(e){let[n,r,i]=t.Lr(e,new Uint8Array(32),t.Ui(`WhisperMessageKeys`));return{cipherKey:n,macKey:r,iv:i.subarray(0,16)}}function E(e,n,r){let i=Yt(e,n);if(i==null)throw Error(`binaryToUint8Array: Falsey path ${n}`);if(!Qt(i))throw Error(`binaryToUint8Array: String not found at path ${n}`);let a=t.Vi(i);if(r&&a.byteLength!==r)throw Error(`binaryToUint8Array: Got unexpected length ${a.byteLength} instead of ${r} at path ${n}`);return a}function D(e,t){let n=Yt(e,t);if(n==null)throw Error(`getInteger: Falsey path ${t}`);if(Qt(n)){let e=parseInt(n,10);if(!Xt(e))throw Error(`getInteger: Value could not be parsed as number at ${t}: {target}`);if(!Zt(e))throw Error(`getInteger: Parsed value not an integer at ${t}: {target}`);return e}if(!Zt(n))throw Error(`getInteger: Value not an integer at ${t}: {target}`);return n}t.do(),t.oo(),n.f();const an=t.jo(t.Mo(),t.ko({privKey:t.Mo().transform(e=>Buffer.from(e,`base64`)),pubKey:t.Mo().transform(e=>Buffer.from(e,`base64`))})),on=t.jo(t.Mo(),t.Oo()),sn=t.ko({id:t.Mo(),ourServiceId:t.Mo(),serviceId:t.Mo(),conversationId:t.Mo(),deviceId:t.Oo(),record:t.Mo(),version:t.To(1).or(t.To(2))});function cn(e,r,i,a){let{id:o,conversationId:s,ourServiceId:l,serviceId:u,json:d}=e,f=sn.parse(JSON.parse(d));if(c.default.strictEqual(f.id,o,`Invalid id`),c.default.strictEqual(f.conversationId,s,`Invalid conversationId`),c.default.strictEqual(f.ourServiceId,l,`Invalid ourServiceId,`),c.default.strictEqual(f.serviceId,u,`Invalid serviceId`),f.version===2)return{id:o,conversationId:s,ourServiceId:l,serviceId:u,deviceId:f.deviceId,record:Buffer.from(f.record,`base64`)};if(f.version===1){let e=t.J(r,l);if(!e)throw Error(`migrateSession: No identity key for ourself!`);let n=t.J(i,l);if(n==null)throw Error(`_maybeMigrateSession: No registration id for ourself!`);let c={identityKeyPublic:e.pubKey,registrationId:n};a.info(`migrateSession: Migrating session with id ${o}`);let d=en(JSON.parse(f.record),c);return{id:o,conversationId:s,ourServiceId:l,serviceId:u,deviceId:f.deviceId,record:Buffer.from($t(d))}}throw n.p(f.version)}function ln(e,n){e.exec(`
    ALTER TABLE sessions
      RENAME TO old_sessions;

    CREATE TABLE sessions (
      id TEXT NOT NULL PRIMARY KEY,
      ourServiceId TEXT NOT NULL,
      serviceId TEXT NOT NULL,
      conversationId TEXT NOT NULL,
      deviceId INTEGER NOT NULL,
      record BLOB NOT NULL
    ) STRICT;
  `);let r=e.prepare(`
    SELECT json -> '$.value' FROM items WHERE id IS ?
  `,{pluck:!0}),i=r.get([`identityKeyMap`]),a=r.get([`registrationIdMap`]);if(!i||!a){n.info(`no identity/registration id`),e.exec(`DROP TABLE old_sessions`);return}let o=an.parse(JSON.parse(i)),s=on.parse(JSON.parse(a)),c=e.prepare(`DELETE FROM old_sessions RETURNING * LIMIT 1000`),l=e.prepare(`
    INSERT INTO sessions
    (id, ourServiceId, serviceId, conversationId, deviceId, record)
    VALUES
    ($id, $ourServiceId, $serviceId, $conversationId, $deviceId, $record)
  `),u=0,d=0;for(;;){let e=c.all();if(e.length===0)break;for(let r of e)try{l.run(cn(r,o,s,n)),u+=1}catch(e){d+=1,n.error(`failed to migrate session`,t.co(e))}}n.info(`migrated ${u} sessions, ${d} failed`),e.exec(`DROP TABLE old_sessions`)}function un(e){e.exec(`
    DROP INDEX IF EXISTS callLinks_adminKey;

    CREATE INDEX callLinks_adminKey
      ON callLinks (adminKey);
  `)}t.Fn();function dn(e){let[n]=t.Vn`
    CREATE TABLE defunctCallLinks (
      roomId TEXT NOT NULL PRIMARY KEY,
      rootKey BLOB NOT NULL,
      adminKey BLOB
    ) STRICT;
  `;e.exec(n)}function fn(e){e.exec(`
    ALTER TABLE defunctCallLinks ADD COLUMN storageID TEXT;
    ALTER TABLE defunctCallLinks ADD COLUMN storageVersion INTEGER;
    ALTER TABLE defunctCallLinks ADD COLUMN storageUnknownFields BLOB;
    ALTER TABLE defunctCallLinks ADD COLUMN storageNeedsSync INTEGER NOT NULL DEFAULT 0;
  `)}t.Fn();function pn(e){let[n]=t.Vn`
    DROP INDEX IF EXISTS syncTasks_order;
    CREATE INDEX syncTasks_delete ON syncTasks (attempts DESC);
  `;e.exec(n)}t.Fn();function mn(e){let[n]=t.Vn`
    ALTER TABLE messages
      ADD COLUMN timestamp INTEGER;
    ALTER TABLE messages
      ADD COLUMN received_at_ms INTEGER;
    ALTER TABLE messages
      ADD COLUMN unidentifiedDeliveryReceived INTEGER;
    ALTER TABLE messages
      ADD COLUMN serverTimestamp INTEGER;

    ALTER TABLE messages
      RENAME COLUMN source TO legacySource;
    ALTER TABLE messages
      ADD COLUMN source TEXT;

    UPDATE messages SET
      timestamp = json_extract(json, '$.timestamp'),
      received_at_ms = json_extract(json, '$.received_at_ms'),
      unidentifiedDeliveryReceived =
        json_extract(json, '$.unidentifiedDeliveryReceived'),
      serverTimestamp =
        json_extract(json, '$.serverTimestamp'),
      source = IFNULL(json_extract(json, '$.source'), '+' || legacySource);

    ALTER TABLE messages
      DROP COLUMN legacySource;
  `;e.exec(n)}t.U(),i.ni(),i.u(),t.Fn(),t.oa();function hn(e,n){let r=_(e),a=e.prepare(`SELECT * FROM unprocessed`).all(),[o]=t.Vn`
    DROP TABLE unprocessed;

    CREATE TABLE unprocessed(
      id TEXT NOT NULL PRIMARY KEY ASC,
      type INTEGER NOT NULL,
      timestamp INTEGER NOT NULL,
      attempts INTEGER NOT NULL,
      receivedAtCounter INTEGER NOT NULL,
      urgent INTEGER NOT NULL,
      story INTEGER NOT NULL,
      serverGuid TEXT NOT NULL,
      serverTimestamp INTEGER NOT NULL,
      isEncrypted INTEGER NOT NULL,
      content BLOB NOT NULL,
      messageAgeSec INTEGER NOT NULL,
      destinationServiceId TEXT NOT NULL,

      -- Not present for 1:1 messages and not sealed messages
      groupId TEXT,

      -- Not present for sealed envelopes
      reportingToken BLOB,
      source TEXT,
      sourceServiceId TEXT,
      sourceDevice TEXT,

      -- Present only for PNP change number
      updatedPni TEXT
    ) STRICT;

    CREATE INDEX unprocessed_timestamp ON unprocessed
      (timestamp);

    CREATE INDEX unprocessed_byReceivedAtCounter ON unprocessed
      (receivedAtCounter);
  `;e.exec(o);let s=e.prepare(`
    INSERT INTO unprocessed
      (id, type, timestamp, attempts, receivedAtCounter, urgent, story,
       serverGuid, serverTimestamp, isEncrypted, content, source,
       messageAgeSec, sourceServiceId, sourceDevice,
       destinationServiceId, reportingToken)
    VALUES
      ($id, $type, $timestamp, $attempts, $receivedAtCounter, $urgent, $story,
       $serverGuid, $serverTimestamp, $isEncrypted, $content, $source,
       $messageAgeSec, $sourceServiceId, $sourceDevice,
       $destinationServiceId, $reportingToken);
  `),c=0;r||a.length&&(n.warn(`no aci, dropping ${a.length} envelopes`),a=[]);for(let e of a){let{id:a,envelope:o,decrypted:l,timestamp:u,attempts:d,version:f,receivedAtCounter:p,urgent:m,story:h,serverGuid:g,serverTimestamp:_,...v}=e;if(f!==2||!o){c+=1;continue}try{let e=t.N.migrations.Envelope.decode(Buffer.from(String(o),`base64`));if(!e.content)throw Error(`Missing envelope content`);let n=l?Buffer.from(String(l),`base64`):e.content;t.ca(a!=null,`Missing id`),s.run({...v,id:a,type:i.d(t.N.migrations.Envelope.Type,e.type)?e.type:t.N.migrations.Envelope.Type.UNKNOWN,content:n??null,isEncrypted:+!l,timestamp:u||Date.now(),attempts:d||0,receivedAtCounter:p||0,urgent:+!!m,story:+!!h,serverGuid:g||t.W(),serverTimestamp:_||0,destinationServiceId:i.si(e.destinationServiceId||r,`Envelope.destinationServiceId`)??null,updatedPni:i.ai(e.updatedPni)?i.oi(i.li(e.updatedPni),`Envelope.updatedPni`):null,messageAgeSec:0,reportingToken:e.reportSpamToken?.length?e.reportSpamToken:null})}catch(e){n.warn(`failed to migrate unprocessed`,a,e)}}c!==0&&n.warn(`dropped ${c} envelopes`)}t.Fn();function gn(e){let[n]=t.Vn`
    ALTER TABLE unprocessed RENAME COLUMN sourceDevice TO legacySourceDevice;
    ALTER TABLE unprocessed ADD COLUMN sourceDevice INTEGER;

    UPDATE unprocessed
    SET sourceDevice = legacySourceDevice;

    ALTER TABLE unprocessed DROP COLUMN legacySourceDevice;
  `;e.exec(n)}t.Fn();function _n(e){let[n]=t.Vn`
    ALTER TABLE sticker_references
      ADD COLUMN stickerId INTEGER NOT NULL DEFAULT -1;
    ALTER TABLE sticker_references
      ADD COLUMN isUnresolved INTEGER NOT NULL DEFAULT 0;

    CREATE INDEX unresolved_sticker_refs
    ON sticker_references (packId, stickerId)
    WHERE isUnresolved IS 1;
  `;e.exec(n)}t.Fn();function vn(e,n){let[r,i]=t.Vn`
    UPDATE conversations
      SET json = json_replace(
        json,
        '$.muteExpiresAt',
        9007199254740991 -- max safe integer
      )
      WHERE json ->> '$.muteExpiresAt' IS ${864e13};
  `,{changes:a}=e.prepare(r).run(i);a!==0&&n.warn(`fixed ${a} conversations`)}t.Fn();function yn(e){let[n]=t.Vn`
    DROP INDEX unprocessed_timestamp;

    ALTER TABLE unprocessed
      ADD COLUMN receivedAtDate INTEGER DEFAULT 0 NOT NULL;

    UPDATE unprocessed
      SET receivedAtDate = timestamp;

    CREATE INDEX unprocessed_byReceivedAtDate ON unprocessed
      (receivedAtDate);
  `;e.exec(n)}t.Fn();function bn(e){let[n]=t.Vn`
    CREATE INDEX syncTasks_type ON syncTasks (type);
  `;e.exec(n)}t.Fn();function xn(e){let[n]=t.Vn`
    CREATE TABLE recentGifs (
      id TEXT NOT NULL PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      previewMedia_url TEXT NOT NULL,
      previewMedia_width INTEGER NOT NULL,
      previewMedia_height INTEGER NOT NULL,
      attachmentMedia_url TEXT NOT NULL,
      attachmentMedia_width INTEGER NOT NULL,
      attachmentMedia_height INTEGER NOT NULL,
      lastUsedAt INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX recentGifs_order ON recentGifs (
      lastUsedAt DESC
    );
  `;e.exec(n)}t.Fn();function Sn(e){let[n]=t.Vn`
    CREATE TABLE notificationProfiles(
      id TEXT PRIMARY KEY NOT NULL,

      name TEXT NOT NULL,
      emoji TEXT,
      /* A numeric representation of a color, like 0xAARRGGBB */
      color INTEGER NOT NULL,

      createdAtMs INTEGER NOT NULL,

      allowAllCalls INTEGER NOT NULL,
      allowAllMentions INTEGER NOT NULL,

      /* A JSON array of conversationId strings */
      allowedMembersJson TEXT NOT NULL,
      scheduleEnabled INTEGER NOT NULL,

      /* 24-hour clock int, 0000-2359 (e.g., 15, 900, 1130, 2345) */
      scheduleStartTime INTEGER,
      scheduleEndTime INTEGER,

      /* A JSON object with true/false for each of the numbers in the Protobuf enum */
      scheduleDaysEnabledJson TEXT,
      deletedAtTimestampMs INTEGER,

      storageID TEXT,
      storageVersion INTEGER,
      storageUnknownFields BLOB,
      storageNeedsSync INTEGER NOT NULL DEFAULT 0
    ) STRICT;
  `;e.exec(n)}function Cn(e){e.exec(`
    DROP TABLE IF EXISTS message_attachments;
  `),e.exec(`
    CREATE TABLE message_attachments (
      messageId TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      -- For editHistoryIndex to be part of the primary key, it cannot be NULL in strict tables.
      -- For that reason, we use a value of -1 to indicate that it is the root message (not in editHistory)
      editHistoryIndex INTEGER NOT NULL,
      attachmentType TEXT NOT NULL, -- 'long-message' | 'quote' | 'attachment' | 'preview' | 'contact' | 'sticker'
      orderInMessage INTEGER NOT NULL,
      conversationId TEXT NOT NULL,
      sentAt INTEGER NOT NULL,
      clientUuid TEXT,
      size INTEGER NOT NULL,
      contentType TEXT NOT NULL,
      path TEXT,
      plaintextHash TEXT,
      localKey TEXT,
      caption TEXT,
      fileName TEXT,
      blurHash TEXT,
      height INTEGER,
      width INTEGER,
      digest TEXT,
      key TEXT,
      iv TEXT,
      downloadPath TEXT,
      version INTEGER,
      incrementalMac TEXT,
      incrementalMacChunkSize INTEGER,
      transitCdnKey TEXT,
      transitCdnNumber INTEGER,
      transitCdnUploadTimestamp INTEGER,
      backupMediaName TEXT,
      backupCdnNumber INTEGER,
      isReencryptableToSameDigest INTEGER,
      reencryptionIv TEXT,
      reencryptionKey TEXT,
      reencryptionDigest TEXT,
      thumbnailPath TEXT,
      thumbnailSize INTEGER,
      thumbnailContentType TEXT,
      thumbnailLocalKey TEXT,
      thumbnailVersion INTEGER,
      screenshotPath TEXT,
      screenshotSize INTEGER,
      screenshotContentType TEXT,
      screenshotLocalKey TEXT,
      screenshotVersion INTEGER,
      backupThumbnailPath TEXT,
      backupThumbnailSize INTEGER,
      backupThumbnailContentType TEXT,
      backupThumbnailLocalKey TEXT,
      backupThumbnailVersion INTEGER,
      storyTextAttachmentJson TEXT,
      localBackupPath TEXT,
      flags INTEGER,
      error INTEGER,
      wasTooBig INTEGER,
      isCorrupted INTEGER,
      copiedFromQuotedAttachment INTEGER,
      pending INTEGER,
      backfillError INTEGER,
      PRIMARY KEY (messageId, editHistoryIndex, attachmentType, orderInMessage)
    ) STRICT;
  `)}function wn(e){e.exec(`
    DROP INDEX IF EXISTS message_attachments_messageId;
    DROP INDEX IF EXISTS message_attachments_plaintextHash;
    DROP INDEX IF EXISTS message_attachments_path;
    DROP INDEX IF EXISTS message_attachments_all_thumbnailPath;
    DROP INDEX IF EXISTS message_attachments_all_screenshotPath;
    DROP INDEX IF EXISTS message_attachments_all_backupThumbnailPath;
  `)}function Tn(e){e.exec(`
    CREATE TABLE donationReceipts(
      id TEXT NOT NULL PRIMARY KEY,
      currencyType TEXT NOT NULL,
      paymentAmount INTEGER NOT NULL,
      paymentDetailJson TEXT NOT NULL,
      paymentType TEXT NOT NULL,
      timestamp INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX donationReceipts_byTimestamp on donationReceipts(timestamp);
  `)}function En(e){e.exec(`
      ALTER TABLE attachment_downloads
          RENAME COLUMN digest TO attachmentSignature;
  `),e.exec(`
    ALTER TABLE message_attachments
      DROP COLUMN iv;
    ALTER TABLE message_attachments
      DROP COLUMN isReencryptableToSameDigest;
    ALTER TABLE message_attachments
      DROP COLUMN reencryptionIv;
    ALTER TABLE message_attachments
      DROP COLUMN reencryptionKey;
    ALTER TABLE message_attachments
      DROP COLUMN reencryptionDigest;
    ALTER TABLE message_attachments
      DROP COLUMN backupMediaName;
  `),e.exec(`
    UPDATE message_attachments
      SET backupCdnNumber = NULL;
  `)}function Dn(e){e.exec(`
    ALTER TABLE donationReceipts DROP COLUMN paymentDetailJson;
    ALTER TABLE donationReceipts DROP COLUMN paymentType;
  `)}function On(e){e.exec(`
    UPDATE conversations
      SET json = json_remove(json,
        '$.wallpaperPreset',
        '$.wallpaperPhotoPointerBase64',
        '$.dimWallpaperInDarkMode',
        '$.autoBubbleColor'
      );

    DELETE FROM items
      WHERE id IN (
        'defaultWallpaperPhotoPointer',
        'defaultWallpaperPreset',
        'defaultDimWallpaperInDarkMode',
        'defaultAutoBubbleColor'
      );
  `)}t.xn();function kn(e){e.exec(`
    ALTER TABLE attachment_downloads
      ADD COLUMN originalSource TEXT NOT NULL DEFAULT ${t.hn.STANDARD};

    UPDATE attachment_downloads
      SET originalSource = source;
  `),e.exec(`
    CREATE TABLE attachment_downloads_backup_stats (
      id INTEGER PRIMARY KEY CHECK (id = 0),
      totalBytes INTEGER NOT NULL,
      completedBytes INTEGER NOT NULL
    ) STRICT;

    INSERT INTO attachment_downloads_backup_stats
      (id, totalBytes, completedBytes)
      VALUES
      (0, 0, 0);

    CREATE TRIGGER attachment_downloads_backup_job_insert
      AFTER INSERT ON attachment_downloads
      WHEN NEW.originalSource = 'backup_import'
      BEGIN
        UPDATE attachment_downloads_backup_stats SET
          totalBytes = totalBytes + NEW.ciphertextSize;
      END;

    CREATE TRIGGER attachment_downloads_backup_job_update
      AFTER UPDATE OF ciphertextSize ON attachment_downloads
      WHEN NEW.originalSource = 'backup_import'
      BEGIN
        UPDATE attachment_downloads_backup_stats SET
          totalBytes = MAX(0, totalBytes - OLD.ciphertextSize + NEW.ciphertextSize)
        WHERE id = 0;
      END;

    CREATE TRIGGER attachment_downloads_backup_job_delete
      AFTER DELETE ON attachment_downloads
      WHEN OLD.originalSource = 'backup_import'
      BEGIN
        UPDATE attachment_downloads_backup_stats SET
          completedBytes = completedBytes + OLD.ciphertextSize
        WHERE id = 0;
      END;
  `)}function An(e){e.exec(`
    ALTER TABLE callLinks
      ADD COLUMN epoch BLOB;
  `),e.exec(`
    ALTER TABLE defunctCallLinks
      ADD COLUMN epoch BLOB;
  `)}t.Fn();function jn(e){let[n]=t.Vn`
    CREATE TABLE chatFolders (
      id TEXT NOT NULL PRIMARY KEY,
      folderType INTEGER NOT NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL,
      showOnlyUnread INTEGER NOT NULL,
      showMutedChats INTEGER NOT NULL,
      includeAllIndividualChats INTEGER NOT NULL,
      includeAllGroupChats INTEGER NOT NULL,
      includedConversationIds TEXT NOT NULL,
      excludedConversationIds TEXT NOT NULL,
      deletedAtTimestampMs INTEGER NOT NULL,
      storageID TEXT,
      storageVersion INTEGER,
      storageUnknownFields BLOB,
      storageNeedsSync INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX chatFolders_by_position on chatFolders (position);
  `;e.exec(n)}function Mn(e){e.exec(`
    ALTER TABLE message_attachments
      ADD COLUMN messageType TEXT;
    ALTER TABLE message_attachments
      ADD COLUMN receivedAt INTEGER;
    ALTER TABLE message_attachments
      ADD COLUMN receivedAtMs INTEGER;
    ALTER TABLE message_attachments
      ADD COLUMN isViewOnce INTEGER;
  `),e.exec(`
    UPDATE message_attachments
    SET
      messageType = messages.type,
      receivedAt = messages.received_at,
      receivedAtMs = messages.received_at_ms,
      isViewOnce = messages.isViewOnce
    FROM (
      SELECT id, type, received_at, received_at_ms, isViewOnce
      FROM messages
    ) AS messages
    WHERE
      message_attachments.messageId IS messages.id
  `),e.exec(`
    CREATE INDEX message_attachments_getOlderMedia ON message_attachments
    (conversationId, attachmentType, receivedAt DESC, sentAt DESC)
    WHERE
      editHistoryIndex IS -1 AND
      messageType IN ('incoming', 'outgoing') AND
      isViewOnce IS NOT 1
  `)}function Nn(e){e.exec(`
    ALTER TABLE message_attachments
      ADD COLUMN duration REAL;
  `)}function Pn(e){e.exec(`
    CREATE TABLE kyberPreKey_triples (
      id TEXT NOT NULL REFERENCES kyberPreKeys(id) ON DELETE CASCADE,
      signedPreKeyId INTEGER NOT NULL,
      baseKey BLOB NOT NULL,
      UNIQUE(id, signedPreKeyId, baseKey) ON CONFLICT FAIL
    ) STRICT;
  `)}t.Fn();function Fn(e,n){let[r,i]=t.Vn`
    DELETE FROM chatFolders
    WHERE folderType IS 1
    AND id NOT IN (
      SELECT id FROM chatFolders
      WHERE folderType IS 1
      ORDER BY storageVersion DESC
      LIMIT 1
    )
  `,a=e.prepare(r).run(i);n.info(`Removed ${a.changes} duplicate all chats chat folders`)}t.Fn();function In(e,n){let[r,i]=t.Vn`
    DELETE FROM notificationProfiles
    WHERE id != lower(id);
  `,a=e.prepare(r).run(i);n.info(`Removed ${a.changes} notification profiles with non-lowercase ids`)}t.Fn();const Ln=t.Vn`
  CREATE TRIGGER messages_on_insert AFTER INSERT ON messages
    WHEN new.isSearchable IS 1
    BEGIN
      INSERT INTO messages_fts
      (rowid, body)
      VALUES
      (new.rowid, new.searchableText);
    END;
`[0],Rn=t.Vn`
  CREATE TRIGGER messages_on_update AFTER UPDATE ON messages
    WHEN
      new.isSearchable IS 1 AND old.searchableText IS NOT new.searchableText
    BEGIN
      UPDATE messages_fts SET body = new.searchableText WHERE rowId = new.rowId;
    END;
`[0];function zn(e){e.exec(`ALTER TABLE messages ADD COLUMN isSearchable INT 
      GENERATED ALWAYS AS (isViewOnce IS NOT 1 AND storyId IS NULL) VIRTUAL;`),e.exec(`
    ALTER TABLE messages ADD COLUMN searchableText TEXT GENERATED ALWAYS AS (
      CASE
        WHEN json->'poll' IS NOT NULL THEN json->'poll'->>'question'
        ELSE body
      END
      ) VIRTUAL;
  `),e.exec(`DROP TRIGGER IF EXISTS messages_on_insert;`),e.exec(Ln),e.exec(`DROP TRIGGER IF EXISTS messages_on_update;`),e.exec(Rn)}t.Fn();function Bn(e,n){let[r,i]=t.Vn`
    UPDATE chatFolders
    SET
      includeAllIndividualChats = 1,
      includeAllGroupChats = 1,
      storageNeedsSync = 1
    WHERE
      folderType = ${1}
      AND (
        includeAllIndividualChats IS 0
        OR
        includeAllGroupChats IS 0
      )
  `,a=e.prepare(r).run(i);n.info(`Updated ${a.changes} all chats chat folders`)}function Vn(e){e.exec(`
    -- Add hasUnreadPollVotes column to messages table
    ALTER TABLE messages ADD COLUMN hasUnreadPollVotes INTEGER NOT NULL DEFAULT 0;

    -- Create partial index for efficient queries
    -- Only indexes rows where hasUnreadPollVotes = 1
    CREATE INDEX messages_unread_poll_votes ON messages (
      conversationId,
      received_at
    ) WHERE hasUnreadPollVotes = 1 AND type IS 'outgoing';
  `)}function Hn(e){e.exec(`
    ALTER TABLE messages ADD COLUMN hasExpireTimer INTEGER NOT NULL
    GENERATED ALWAYS AS (COALESCE(expireTimer, 0) > 0) VIRTUAL;     
  `)}function Un(e){e.exec(`DROP INDEX IF EXISTS messages_conversationId_hasExpireTimer_expirationStartTimestamp;`),e.exec(`
    CREATE INDEX messages_conversationId_expirationStartTimestamp
    ON messages (conversationId, expirationStartTimestamp)
    WHERE hasExpireTimer IS 1;
  `)}function Wn(e){e.exec(`
    ALTER TABLE messages
      ADD COLUMN hasPreviews INTEGER NOT NULL
      GENERATED ALWAYS AS (
        IFNULL(json_array_length(json, '$.preview'), 0) > 0
      );

    CREATE INDEX messages_hasPreviews
      ON messages (conversationId, received_at DESC, sent_at DESC)
      WHERE
        hasPreviews IS 1 AND
        isViewOnce IS NOT 1 AND
        type IN ('incoming', 'outgoing');
  `)}t.Fn();function Gn(e){let[n]=t.Vn`
    CREATE TABLE pinnedMessages (
     	id               INTEGER PRIMARY KEY AUTOINCREMENT,
     	conversationId   TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
     	messageId        TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
     	messageSentAt    INTEGER NOT NULL,
     	messageSenderAci TEXT NOT NULL,
     	pinnedByAci      TEXT NOT NULL,
     	pinnedAt         INTEGER NOT NULL,
     	expiresAt        INTEGER,
     	UNIQUE (conversationId, messageId)
    ) STRICT;

    CREATE INDEX pinnedMessages_byConversation
      ON pinnedMessages(
        conversationId,
        pinnedAt DESC,
        messageId
      );

    CREATE INDEX pinnedMessages_byExpiresAt
      ON pinnedMessages(
        expiresAt ASC
      )
      WHERE expiresAt IS NOT NULL;
  `;e.exec(n)}t.Fn();function Kn(e,n){let[r,i]=t.Vn`
    UPDATE messages 
      SET 
        json = json_remove(json, '$.poll'),
        hasUnreadPollVotes = 0
      WHERE isErased = 1 AND (
        json->'poll' IS NOT NULL OR
        hasUnreadPollVotes IS NOT 0
      )
  `,a=e.prepare(r).run(i);n.info(`Updated ${a.changes} poll messages`)}t.Fn();function qn(e){let[n]=t.Vn`
    -- We only need the 'messageId' column
    ALTER TABLE pinnedMessages DROP COLUMN messageSentAt;
    ALTER TABLE pinnedMessages DROP COLUMN messageSenderAci;

    -- We dont need to know who pinned the message
    ALTER TABLE pinnedMessages DROP COLUMN pinnedByAci;
  `;e.exec(n)}t.Fn();function Jn(e,n){let[r]=t.Vn`
      DELETE FROM messages 
      WHERE id IN (
        SELECT messages.id from messages
        INNER JOIN conversations ON messages.conversationId = conversations.id 
        WHERE 
          conversations.type = 'group'
          AND messages.storyId IS NOT NULL  
          AND NOT EXISTS (
            SELECT 1 FROM messages AS messages_exists
            WHERE messages.storyId = messages_exists.id AND messages_exists.isErased IS NOT 1
          )
      )
  `,i=e.prepare(r).run();i.changes>0&&n.warn(`Deleted ${i.changes} group story replies without matching stories`)}t.Fn();function Yn(e){let[n]=t.Vn`
    CREATE TABLE megaphones (
      id TEXT NOT NULL PRIMARY KEY,
      desktopMinVersion TEXT,
      priority INTEGER NOT NULL,
      dontShowBeforeEpochMs INTEGER NOT NULL,
      dontShowAfterEpochMs INTEGER NOT NULL,
      showForNumberOfDays INTEGER NOT NULL,
      primaryCtaId TEXT,
      secondaryCtaId TEXT,
      primaryCtaDataJson TEXT,
      secondaryCtaDataJson TEXT,
      conditionalId TEXT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      primaryCtaText TEXT,
      secondaryCtaText TEXT,
      imagePath TEXT,
      localeFetched TEXT NOT NULL,
      shownAt INTEGER,
      snoozedAt INTEGER,
      snoozeCount INTEGER NOT NULL,
      isFinished INTEGER NOT NULL
    ) STRICT;
  `;e.exec(n)}t.Fn();function Xn(e,n){let[r,i]=t.Vn`
    WITH rowsKeepingUsername AS (
      SELECT
        rowId,
        json ->> '$.username' AS username,
        MAX(active_at)
      FROM conversations
      WHERE username IS NOT NULL
      GROUP BY username
    )
    UPDATE conversations AS c
    SET json = json_patch(json, ${JSON.stringify({username:null,needsStorageServiceSync:!0})})
    WHERE json ->> '$.username' IS NOT NULL
      AND c.rowId NOT IN (
        SELECT rowId from rowsKeepingUsername
      );
  `,a=e.prepare(r).run(i);a.changes>0&&n.warn(`Removed duplicate usernames from ${a.changes} conversations`)}function Zn(e){e.exec(`
    ALTER TABLE messages
      ADD COLUMN hasContacts INTEGER NOT NULL
      GENERATED ALWAYS AS (
        IFNULL(json_array_length(json, '$.contact'), 0) > 0
      );

    CREATE INDEX messages_hasContacts
      ON messages (conversationId, received_at DESC, sent_at DESC)
      WHERE
        hasContacts IS 1 AND
        isViewOnce IS NOT 1 AND
        type IN ('incoming', 'outgoing');
  `)}function Qn(e){e.exec(`
    CREATE INDEX message_attachments_sortBiggerMedia ON message_attachments
    (conversationId, attachmentType, size DESC, receivedAt DESC, sentAt DESC)
    WHERE
      editHistoryIndex IS -1 AND
      messageType IN ('incoming', 'outgoing') AND
      isViewOnce IS NOT 1;
  `)}i.fi(),t.Fn();function $n(e){let[n,r]=t.Vn`
    SELECT
      pin.id AS pinMessageId,
      target.sourceServiceId AS targetAuthorAci,
      target.sent_at AS targetSentTimestamp
    FROM messages AS pin
    LEFT JOIN messages AS target
      ON pin.json ->> '$.pinnedMessageId' = target.id
    WHERE pin.type IS 'pinned-message-notification'
  `;return e.prepare(n).all(r)}function er(e){return e.targetSentTimestamp==null?`target message not found`:e.targetAuthorAci==null?`target message missing sourceServiceId`:i.pi(e.targetAuthorAci)?null:`target message sourceServiceId is not aci`}function tr(e,n){let[r,i]=t.Vn`
    UPDATE messages
    SET json = json_patch(json, ${JSON.stringify({pinnedMessageId:null,pinMessage:{targetAuthorAci:n.targetAuthorAci,targetSentTimestamp:n.targetSentTimestamp}})})
    WHERE id = ${n.pinMessageId};
  `;e.prepare(r).run(i)}function nr(e,n){let[r,i]=t.Vn`
    DELETE FROM messages
    WHERE id = ${n.pinMessageId};
  `;e.prepare(r).run(i)}function rr(e,t){for(let n of $n(e)){let r=er(n);r==null?tr(e,n):(nr(e,n),t.warn(`Dropped pin message ${n.pinMessageId} (reason: ${r})`))}}function ir(e){e.exec(`
    CREATE TABLE key_transparency_account_data (
      aci TEXT NOT NULL PRIMARY KEY,
      data BLOB NOT NULL
    ) STRICT;
  `)}function ar(e){e.exec(`
      CREATE TABLE attachments_protected_from_deletion (
        path TEXT NOT NULL,
        UNIQUE (path)
      ) STRICT;
    `),e.exec(`
    CREATE INDEX message_attachments_plaintextHash ON message_attachments (plaintextHash);
  `),e.exec(`
    CREATE INDEX message_attachments_path ON message_attachments (path);
  `),e.exec(`
    CREATE INDEX message_attachments_thumbnailPath ON message_attachments (thumbnailPath);
  `),e.exec(`
    CREATE INDEX message_attachments_screenshotPath ON message_attachments (screenshotPath);
  `),e.exec(`
    CREATE INDEX message_attachments_backupThumbnailPath ON message_attachments (backupThumbnailPath);
  `),e.exec(`
    CREATE TRIGGER stop_protecting_attachments_after_update 
    AFTER UPDATE OF path, thumbnailPath, screenshotPath, backupThumbnailPath 
    ON message_attachments
    WHEN 
      OLD.path IS NOT NEW.path OR
      OLD.thumbnailPath IS NOT NEW.thumbnailPath OR
      OLD.screenshotPath IS NOT NEW.screenshotPath OR
      OLD.backupThumbnailPath IS NOT NEW.backupThumbnailPath
    BEGIN
      DELETE FROM attachments_protected_from_deletion 
      WHERE path IN (NEW.path, NEW.thumbnailPath, NEW.screenshotPath, NEW.backupThumbnailPath);
    END;
  `),e.exec(`
    CREATE TRIGGER stop_protecting_attachments_after_insert 
    AFTER INSERT 
    ON message_attachments
    BEGIN
      DELETE FROM attachments_protected_from_deletion 
      WHERE path IN (NEW.path, NEW.thumbnailPath, NEW.screenshotPath, NEW.backupThumbnailPath);
    END;
  `)}function or(e){e.exec(`
    DROP TABLE attachments_protected_from_deletion;
    
    CREATE TABLE attachments_protected_from_deletion (
      path TEXT NOT NULL,
      messageId TEXT NOT NULL,
      PRIMARY KEY (path, messageId)
    ) STRICT;
  `),e.exec(`
    DROP TRIGGER stop_protecting_attachments_after_update;
    
    CREATE TRIGGER stop_protecting_attachments_after_update 
    AFTER UPDATE OF path, thumbnailPath, screenshotPath, backupThumbnailPath 
    ON message_attachments
    WHEN 
      OLD.path IS NOT NEW.path OR
      OLD.thumbnailPath IS NOT NEW.thumbnailPath OR
      OLD.screenshotPath IS NOT NEW.screenshotPath OR
      OLD.backupThumbnailPath IS NOT NEW.backupThumbnailPath
    BEGIN
      DELETE FROM attachments_protected_from_deletion 
      WHERE 
        messageId IS NEW.messageId 
        AND path IN (
          NEW.path, 
          NEW.thumbnailPath, 
          NEW.screenshotPath, 
          NEW.backupThumbnailPath
        );
    END;
  `),e.exec(`
    DROP TRIGGER stop_protecting_attachments_after_insert;

    CREATE TRIGGER stop_protecting_attachments_after_insert 
    AFTER INSERT 
    ON message_attachments
    BEGIN
      DELETE FROM attachments_protected_from_deletion 
      WHERE 
        messageId IS NEW.messageId 
        AND path IN (
          NEW.path, 
          NEW.thumbnailPath, 
          NEW.screenshotPath, 
          NEW.backupThumbnailPath
        );
    END;
  `)}t.Fn();function sr(e){let[n]=t.Vn`
    ALTER TABLE callLinks DROP COLUMN epoch;
    ALTER TABLE defunctCallLinks DROP COLUMN epoch;
  `;e.exec(n)}t.do(),t.ja();const O=t.Mo().or(t.go()).optional().transform(e=>e||void 0),cr=t.ko({e164:O,name:O,profileName:O,profileFamilyName:O,systemGivenName:O,systemFamilyName:O,systemNickname:O,nicknameGivenName:O,nicknameFamilyName:O,username:O}).passthrough();function lr(e,n){let r=e.prepare(`SELECT * FROM conversations`).all(),i=e.prepare(`
    UPDATE conversations
    SET
      json = $json,
      e164 = $e164,
      name = $name,
      profileName = $profileName,
      profileFamilyName = $profileFamilyName
    WHERE
      id is $id
  `),a=0;for(let e of r){let r=t.za(cr,JSON.parse(e.json));if(!r.success){n.warn(`failed to parse conversation json ${e.id}`,r.error);continue}let o=JSON.stringify(r.data),s=e.e164||null,c=e.name||null,l=e.profileName||null,u=e.profileFamilyName||null;o===e.json&&s===e.e164&&c===e.name&&l===e.profileName&&u===e.profileFamilyName||(a+=1,i.run({id:e.id,json:o,e164:s,name:c,profileName:l,profileFamilyName:u}))}a!==0&&n.warn(`fixed ${a} conversations`)}t.Fn();function ur(e,n){let[r,i]=t.Vn`
    UPDATE messages AS message
      SET json = json_remove(
        json_set(
          message.json,
          '$.pollTerminateNotification.pollTimestamp',
          COALESCE(
            (
              SELECT poll.timestamp
              FROM messages AS poll
              WHERE poll.id = message.json ->> '$.pollTerminateNotification.pollMessageId'
            ),
            0
          )
        ),
        '$.pollTerminateNotification.pollMessageId'
      )
      WHERE
        message.type IS 'poll-terminate' AND
        message.json -> '$.pollTerminateNotification' IS NOT NULL;
  `,a=e.prepare(r).run(i);n.info(`Updated ${a.changes} poll terminate notifications`)}t.do(),t.ja();function dr(e){return e?.trim()||void 0}const fr=t.Mo().nullish().transform(dr),pr=t.ko({profileName:fr,profileFamilyName:fr}).passthrough();function mr(e,n){let r=e.prepare(`SELECT * FROM conversations`).all(),i=e.prepare(`
    UPDATE conversations
    SET
      json = $json,
      profileName = $profileName,
      profileFamilyName = $profileFamilyName
    WHERE
      id is $id
  `),a=0;for(let e of r){let r=t.za(pr,JSON.parse(e.json));if(!r.success){n.warn(`failed to parse conversation json ${e.id}`,r.error);continue}let{profileName:o,profileFamilyName:s}=r.data;if(o===(e.profileName??void 0)&&s===(e.profileFamilyName??void 0))continue;let c=JSON.stringify(r.data);a+=1,i.run({id:e.id,json:c,profileName:o??null,profileFamilyName:s??null})}a>0&&n.warn(`fixed ${a} conversation(s)`)}t.Fn();function hr(e){let[n]=t.Vn`
    UPDATE items
    SET json = json_set(
      json,
      '$.value',
      CASE json_extract(json, '$.value')
        WHEN 'EmojiSkinTone.None' THEN ''
        WHEN 'EmojiSkinTone.Type1' THEN '1F3FB'
        WHEN 'EmojiSkinTone.Type2' THEN '1F3FC'
        WHEN 'EmojiSkinTone.Type3' THEN '1F3FD'
        WHEN 'EmojiSkinTone.Type4' THEN '1F3FE'
        WHEN 'EmojiSkinTone.Type5' THEN '1F3FF'
        ELSE ''
      END
    )
    WHERE id IS 'emojiSkinToneDefault';
  `;e.exec(n)}t.Fn();function gr(e){let[n,r]=t.Vn`
    SELECT * FROM emojis;
  `;return e.prepare(n).all(r)}function _r(e){if(e.length===0)return[];let n=new Map;for(let[e,r]of Object.entries(t.A))n.set(r.shortName,e);let r=[];for(let t of e){if(t.shortName==null||t.lastUsage==null)continue;let e=n.get(t.shortName);e!=null&&r.push({emoji:e,lastUsedAt:t.lastUsage})}return r}function vr(e){let[n]=t.Vn`
    CREATE TABLE recentEmojis (
      emoji TEXT NOT NULL PRIMARY KEY,
      lastUsedAt INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX recentEmojis_order ON recentEmojis (lastUsedAt DESC);
  `;e.exec(n)}function yr(e,t){if(t.length===0)return;let n=e.prepare(`
    INSERT INTO recentEmojis (emoji, lastUsedAt) VALUES ($emoji, $lastUsedAt);
  `);for(let e of t)n.run({emoji:e.emoji,lastUsedAt:e.lastUsedAt})}function br(e){let[n]=t.Vn`
    DROP TABLE emojis;
  `;e.exec(n)}function xr(e){vr(e),yr(e,_r(gr(e))),br(e)}function Sr(e){e.exec(`
    DROP TABLE attachments_protected_from_deletion;

    CREATE TABLE attachments_protected_from_deletion (
      path TEXT NOT NULL,
      reuseToken TEXT NOT NULL,
      PRIMARY KEY (path, reuseToken)
    ) STRICT;

    CREATE INDEX attachments_protected_from_deletion_reuseToken
      ON attachments_protected_from_deletion (reuseToken);

    DROP TRIGGER stop_protecting_attachments_after_update;
    DROP TRIGGER stop_protecting_attachments_after_insert;
  `)}t.do(),t.Fn(),i._i(),t.xt(),t.Ut(),t.oo();function Cr(e,n,r,{userDataPath:i}){let a=e.prepare(`
    UPDATE conversations SET
      json = $json,
      members = $members,
      name = $name
    WHERE id = $id;
    `),o=t.ft(i),c=t.pt(i),l=t.gt(i),u=Or(o),d=Or(c),f=Or(l),p=e=>{if(e.type===`group`&&wr(e)&&e.active_at==null&&e.messagesDeleted&&(e.left||e.terminated)){let r=`cleanConversation(${e.id}/groupv2(${e.groupId})`;n.info(`${r}: Cleaning...`),Dr(e).map(f).forEach((e,i)=>{try{(0,s.unlinkSync)(e)}catch(e){n.error(`${r}: Failed to deleft draft file at index ${i}`,t.co(e))}}),Tr(e).map(u).forEach((e,i)=>{try{(0,s.unlinkSync)(e)}catch(e){n.error(`${r}: Failed to delete avatar file at index ${i}`,t.co(e))}}),Er(e).map(d).forEach((e,i)=>{try{(0,s.unlinkSync)(e)}catch(e){n.error(`${r}: Failed to delete avatar draft index ${i}`,t.co(e))}});let i={...e,...kr,...Ar},o;o=i.membersV2?i.membersV2.map(e=>e.aci).join(` `):i.members?i.members.join(` `):null,a.run({id:i.id,json:t.Ln(i),members:o,name:i.name??null})}},m=e.prepare(`
    SELECT json
    FROM conversations
    ORDER BY id ASC;
    `,{pluck:!0}).all().map(e=>t.In(e));n.info(`About to iterate through ${m.length} conversations`);for(let e of m)p(e)}function wr(e){return!!(e.groupVersion===2&&e.groupId&&Buffer.from(e.groupId,`base64`).byteLength===32)}function Tr(e){let{avatar:t,profileAvatar:n}=e,r=[];return t&&t.path&&r.push(t.path),n&&n.path&&r.push(n.path),r}function Er(e){let{avatars:t}=e,n=[];return(t||[]).forEach(e=>{e.imagePath&&n.push(e.imagePath)}),n}function Dr(e){let t=e.draftAttachments||[],n=[];return(t||[]).forEach(e=>{if(e.pending)return;let{path:t,screenshotPath:r}=e;t&&n.push(t),r&&n.push(r)}),n}const Or=e=>n=>{let r=(0,a.normalize)((0,a.join)(e,n));if(!t.Wt(r,e))throw Error(`Invalid relative path`);return r};t.Mo().brand(`mimeType`);const kr={draftChanged:void 0,draftAttachments:void 0,draftBodyRanges:void 0,draftIsViewOnce:void 0,draftTimestamp:void 0,inbox_position:void 0,lastMessageDeletedForEveryone:void 0,lastMessageDeletedForEveryoneByAdminAci:void 0,lastMessageAuthorAci:void 0,lastMessage:void 0,lastMessageBodyRanges:void 0,lastMessagePrefix:void 0,lastMessageAuthor:void 0,lastMessageStatus:void 0,lastMessageReceivedAt:void 0,lastMessageReceivedAtMs:void 0,markedUnread:void 0,messageCount:void 0,messageCountBeforeMessageRequests:void 0,messageRequestResponseType:void 0,messagesDeleted:!0,quotedMessageId:void 0,sentMessageCount:void 0,timestamp:void 0,unreadCount:void 0,unreadMentionsCount:void 0,active_at:void 0,draft:void 0,draftEditMessage:void 0,isArchived:void 0,pendingUniversalTimer:void 0},Ar={addedBy:void 0,color:void 0,colorFromPrimary:void 0,conversationColor:void 0,customColor:void 0,customColorId:void 0,wallpaperPhotoPointerBase64:void 0,wallpaperPreset:void 0,dimWallpaperInDarkMode:void 0,autoBubbleColor:void 0,hideStory:void 0,isReported:void 0,name:void 0,profileSharing:void 0,pendingUniversalTimer:void 0,pendingRemovedContactNotification:void 0,reportingToken:void 0,left:void 0,storySendMode:void 0,groupVerifiedNameHash:void 0,members:void 0,derivedGroupV2Id:void 0,secretParams:void 0,publicParams:void 0,revision:void 0,senderKeyInfo:void 0,accessControl:void 0,announcementsOnly:void 0,terminated:void 0,avatar:void 0,avatars:void 0,description:void 0,expireTimer:void 0,expireTimerVersion:1,membersV2:void 0,pendingMembersV2:void 0,pendingAdminApprovalV2:void 0,bannedMembersV2:void 0,groupInviteLinkPassword:void 0,previousGroupV1Id:void 0,previousGroupV1Members:void 0,acknowledgedGroupNameCollisions:void 0,isTemporary:void 0,temporaryMemberCount:void 0,unblurredAvatarPath:void 0,remoteAvatarUrl:void 0};function jr(e){e.exec(`
    INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
  `)}t.Fn();function Mr(e,n){let[r,i]=t.Vn`
      UPDATE messages
      SET json = json_remove(json, '$.storyReplyContext.attachment')
      WHERE isStory = 0

      /* we want to find all messages with a non-null storyId, but using string 
      comparison (instead of a non-null check) here causes Sqlite to use the 
      storyId index */
      AND storyId > '0'
      
      AND json->'$.storyReplyContext.attachment' IS NOT NULL;
  `,a=e.prepare(r).run(i);n.info(`updateToSchemaVersion1760: removed storyReplyContext.attachment from ${a.changes} message(s)`)}t.Fn(),t.oo();const k=`items`,Nr=`blocked`,Pr=`blocked-uuids`,Fr=`blocked-groups`;function Ir(e,n){let r=`updateToSchemaVersion1770`;try{let n=t.kn(e,k,Nr);n?.value&&t.Dn(e,k,{id:Nr,value:n.value.map(e=>({e164:e,blockedAt:void 0}))})}catch(e){n.error(`${r}: Failed to update '${Nr}' item`,t.co(e))}try{let n=t.kn(e,k,Pr);n?.value&&t.Dn(e,k,{id:Pr,value:n.value.map(e=>({serviceId:e,blockedAt:void 0}))})}catch(e){n.error(`${r}: Failed to update '${Pr}' item`,t.co(e))}try{let n=t.kn(e,k,Fr);n?.value&&t.Dn(e,k,{id:Fr,value:n.value.map(e=>({groupId:e,blockedAt:void 0}))})}catch(e){n.error(`${r}: Failed to update '${Fr}' item`,t.co(e))}}function Lr(e){e.exec(`
    INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
  `)}t.Fn();function Rr(e){let[n]=t.Vn`
    UPDATE conversations
    SET json = json_remove(
      CASE json_extract(json, '$.dontNotifyForMentionsIfMuted')
        WHEN 1 THEN json_set(json, '$.notifyForMentionsIfMuted', json('false'))
        ELSE json
      END,
      '$.dontNotifyForMentionsIfMuted'
    )
    WHERE json_extract(json, '$.dontNotifyForMentionsIfMuted') IS NOT NULL;
  `;e.exec(n)}t.Fn();function zr(e,n){e.exec(`
    ALTER TABLE defunctCallLinks
    ADD COLUMN addedAt INTEGER;
  `);let[r]=t.Vn`
    DELETE FROM defunctCallLinks
    WHERE adminKey IS NULL AND storageID IS NULL;
  `,i=e.prepare(r).run();n.info(`updateToSchemaVersion1800: Deleted ${i.changes} defunct call links`);let[a,o]=t.Vn`
    UPDATE defunctCallLinks
    SET addedAt = ${Date.now()}, storageNeedsSync = 1
  `,s=e.prepare(a).run(o);n.info(`updateToSchemaVersion1800: Updated ${s.changes} defunct call links`),e.exec(`
    ALTER TABLE defunctCallLinks
    ALTER COLUMN addedAt SET NOT NULL;
  `),e.exec(`
    CREATE INDEX defunctCallLinks_expiring ON defunctCallLinks(addedAt);
  `),e.exec(`
    CREATE INDEX callLinks_expiring ON callLinks(deletedAt);
  `)}t.Fn();function Br(e,n){let[r]=t.Vn`
    UPDATE conversations
    SET groupId = json ->> '$.groupId'
    WHERE type IS 'group'
      AND json ->> '$.groupId' IS NOT NULL
      AND groupId IS NOT json ->> '$.groupId';
  `,i=e.prepare(r).run();n.info(`Updated groupId for ${i.changes} conversations`)}function Vr(e){e.exec(`
    ALTER TABLE message_attachments
      ADD COLUMN audioWaveform BLOB;
  `)}t.do();const Hr=t.ko({type:t.To(`buffer`),data:t.yo(t.Oo().min(0).max(255))});function Ur(e,t){let n=e.prepare(`
    SELECT json ->> '$.value' FROM items WHERE id IS 'authCredentialSalt'
  `,{pluck:!0}).get();if(n==null)return;let r;try{r=Hr.parse(JSON.parse(String(n)))}catch(e){t.error(`Failed to migrate auth credential salt`,e);return}e.prepare(`
    UPDATE items SET json = $json WHERE id IS 'authCredentialSalt'
  `).run({json:JSON.stringify({id:`authCredentialSalt`,value:l.Buffer.from(r.data).toString(`base64`)})}),t.info(`Migrated authCredentialSalt to base64`)}function Wr(e){e.exec(`
    ALTER TABLE message_attachments
      ADD COLUMN transcodingTargetQuality INTEGER;
  `)}t.do();const Gr=t.ko({name:t.Mo(),index:t.Oo(),uniqueId:t.Mo()});function Kr(e){return e.index===0?process.platform===`win32`?{type:`windowsCommunications`}:{type:`nonWindowsDefault`}:process.platform===`win32`&&e.index===1?{type:`windowsConsole`}:{type:`specificDevice`,device:{name:e.name,uniqueId:e.uniqueId}}}function qr(e,t){let n=[`preferred-audio-input-device`,`preferred-audio-output-device`],r=e.prepare(`
        SELECT json ->> '$.value' FROM items WHERE id IS $id
      `,{pluck:!0}),i=e.prepare(`
        UPDATE items SET json = $json WHERE id IS $id
      `);for(let e of n){let n=r.get({id:e});if(n==null)continue;let a;try{a=Gr.parse(JSON.parse(String(n)))}catch(n){t.error(`Failed to parse ${e}`,n);continue}i.run({id:e,json:JSON.stringify({id:e,value:Kr(a)})})}}t.Fn();function Jr(e){let[n]=t.Vn`
    CREATE TABLE favorite_stickers (
      packId TEXT NOT NULL,
      stickerId INTEGER NOT NULL,
      packKey TEXT,
      favoritedAtTimestampMs INTEGER,
      deletedAtTimestampMs INTEGER,
      status TEXT NOT NULL,
      storageID TEXT,
      storageVersion INTEGER,
      storageUnknownFields BLOB,
      storageNeedsSync INTEGER NOT NULL DEFAULT 0,

      PRIMARY KEY (packId, stickerId)
    ) STRICT;

    CREATE INDEX favorite_stickers_by_favoritedAtTimestampMs on favorite_stickers (favoritedAtTimestampMs);
  `;e.exec(n)}t.t(),t.Fn(),i.gr();const Yr={0:45,60:30,180:30,240:50,300:40,360:45};function Xr(e,t,n){let r=(e-t)*100/(n-t),i=Yr[t];return r*(Yr[n]-i)/100+i}function Zr(e){let t=45;return t=e<60?Xr(e,0,60):e<180?30:e<240?Xr(e,180,240):e<300?Xr(e,240,300):Xr(e,300,360),t}function A(e){return t.n(t.v(e),null)}const Qr=t.x({hue:t.b(),saturation:t.b(),lightness:t.y(t.b())}),$r=t.x({start:Qr,end:t.y(Qr),deg:t.y(t.b())}),ei=t.x({id:t.T(),value:A($r)}),ti=t.x({color:t.T(),customColorData:A(ei)}),ni=t.x({colors:A(t.C(t.T(),A($r))),version:t.y(t.b()),order:A(t.o(t.T()))}),ri=t.x({conversationColor:t.y(t.T()),customColor:A($r),customColorId:t.y(t.T())});function ii(e){let t=e.hue,n=e.saturation/100,r=e.lightness??Zr(e.hue)/100,i=n*Math.min(r,1-r);function a(e){let n=(e+t/30)%12;return r-i*Math.max(Math.min(n-3,9-n,1),-1)}let o=Math.round(255*a(0)),s=Math.round(255*a(8)),c=Math.round(255*a(4));return(255<<24|o<<16|s<<8|c)>>>0}function ai(e){return(e%360+360)%360}function oi(e){return e.end==null?{solid:ii(e.start)}:{gradient:{start:ii(e.start),end:ii(e.end),angle:i.mr.fromNumber(ai(Math.round(e.deg??0)))}}}const si=new Set([`ultramarine`,`crimson`,`vermilion`,`burlap`,`forest`,`wintergreen`,`teal`,`blue`,`indigo`,`violet`,`plum`,`taupe`,`steel`,`ember`,`midnight`,`infrared`,`lagoon`,`fluorescent`,`basil`,`sublime`,`sea`,`tangerine`]);function ci(e){return si.has(e)}function li(e,n){let[r,i]=t.Vn`
    INSERT INTO customChatColors
      (solid, gradientStart, gradientEnd, gradientAngle)
    VALUES (
      ${n.solid??null},
      ${n.gradient?.start??null},
      ${n.gradient?.end??null},
      ${n.gradient?.angle??null}
    )
    RETURNING id
  `,a=e.prepare(r).get(i);if(a==null)throw Error(`insertCustomChatColor: Failed to insert`);return a.id}var ui=class{#e;#t=new Map;constructor(e){this.#e=e}insert(e,t){if(this.#t.has(e))return;let n=li(this.#e,oi(t));this.#t.set(e,n)}getOrInsert(e,t){return t!=null&&this.insert(e,t),this.#t.get(e)??null}};function di(e,t){if(ci(e.color))return{bubbleColorPreset:e.color};if(e.color!==`custom`||e.customColorData==null)return null;let{id:n,value:r}=e.customColorData,i=t.getOrInsert(n,r);return i==null?null:{customChatColorId:i}}function fi(e,t){let n=e.colors??{};for(let r of e.order??[]){let e=n[r];e!=null&&t.insert(r,e)}for(let[e,r]of Object.entries(n))r!=null&&t.insert(e,r)}function pi(e,t){if(e.conversationColor!=null&&ci(e.conversationColor))return{bubbleColorPreset:e.conversationColor};if(e.conversationColor!==`custom`||e.customColorId==null)return null;let n=t.getOrInsert(e.customColorId,e.customColor);return n==null?null:{customChatColorId:n}}function mi(e,n){let[r,i]=t.Vn`
    SELECT json FROM items
    WHERE id IS ${n}
  `,a=e.prepare(r).get(i);return a==null?null:JSON.parse(a.json).value}function hi(e,n){let[r,i]=t.Vn`
    DELETE FROM items
    WHERE id IS ${n}
  `;e.prepare(r).run(i)}function gi(e){let[n]=t.Vn`
    CREATE TABLE customChatColors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solid INTEGER,
      gradientStart INTEGER,
      gradientEnd INTEGER,
      gradientAngle INTEGER
    ) STRICT;

    -- Always has exactly one row for our account
    -- It's intended to mirror AccountData/AccountSettings in Backups.proto
    --
    -- In the future we can migrate more things from "items" table and from the
    -- isMe conversation
    CREATE TABLE account (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      defaultBubbleColorPreset TEXT,
      defaultCustomChatColorId INTEGER
        REFERENCES customChatColors(id) ON DELETE SET NULL
    ) STRICT;

    INSERT INTO account (id) VALUES (1);

    ALTER TABLE conversations
      ADD COLUMN bubbleColorPreset TEXT;

    ALTER TABLE conversations
      ADD COLUMN customChatColorId INTEGER
        REFERENCES customChatColors(id) ON DELETE SET NULL;

    CREATE INDEX conversations_customChatColorId
      ON conversations (customChatColorId);
  `;e.exec(n)}function _i(e,t,n){let r=`customColors`,i=mi(e,r);if(i==null)return;let a=ni.safeParse(i);a.success?fi(a.data,n):t.warn(`failed to parse ${r}`,a.error),hi(e,r)}function vi(e,n,r){let i=`defaultConversationColor`,a=mi(e,i);if(a==null)return;let o=ti.safeParse(a);o.success||n.warn(`failed to parse ${i}`,o.error);let s=o.success?di(o.data,r):null;if(hi(e,i),s!=null){let[n,r]=t.Vn`
      UPDATE account
      SET
        defaultBubbleColorPreset = ${s.bubbleColorPreset??null},
        defaultCustomChatColorId = ${s.customChatColorId??null}
      WHERE id = 1
    `;e.prepare(n).run(r)}}function yi(e,n,r){let[i]=t.Vn`
    SELECT id, json
    FROM conversations
    WHERE
      json ->> 'conversationColor' IS NOT NULL OR
      json ->> 'customColorId' IS NOT NULL OR
      json ->> 'customColor' IS NOT NULL
  `,[a]=t.Vn`
    UPDATE conversations
    SET
      json = JSON_PATCH(json, $patch),
      bubbleColorPreset = $bubbleColorPreset,
      customChatColorId = $customChatColorId
    WHERE id IS $id
  `,o=e.prepare(i).all(),s=e.prepare(a);for(let e of o){let t=ri.safeParse(JSON.parse(e.json));t.success||n.warn(`failed to parse conversation ${e.id}`,t.error);let i=t.success?pi(t.data,r):null,a=i?.bubbleColorPreset??null,o=i?.customChatColorId??null,c=JSON.stringify({conversationColor:null,customColor:null,customColorId:null});s.run({id:e.id,patch:c,bubbleColorPreset:a,customChatColorId:o})}}function bi(e,t){gi(e);let n=new ui(e);_i(e,t,n),vi(e,t,n),yi(e,t,n)}t.U(),t.Fn(),t.oa();const{keyBy:xi}=h.default;function Si(e){e.exec(`
    CREATE TABLE messages(
      id STRING PRIMARY KEY ASC,
      json TEXT,

      unread INTEGER,
      expires_at INTEGER,
      sent_at INTEGER,
      schemaVersion INTEGER,
      conversationId STRING,
      received_at INTEGER,
      source STRING,
      sourceDevice STRING,
      hasAttachments INTEGER,
      hasFileAttachments INTEGER,
      hasVisualMediaAttachments INTEGER
    );
    CREATE INDEX messages_unread ON messages (
      unread
    );
    CREATE INDEX messages_expires_at ON messages (
      expires_at
    );
    CREATE INDEX messages_receipt ON messages (
      sent_at
    );
    CREATE INDEX messages_schemaVersion ON messages (
      schemaVersion
    );
    CREATE INDEX messages_conversation ON messages (
      conversationId,
      received_at
    );
    CREATE INDEX messages_duplicate_check ON messages (
      source,
      sourceDevice,
      sent_at
    );
    CREATE INDEX messages_hasAttachments ON messages (
      conversationId,
      hasAttachments,
      received_at
    );
    CREATE INDEX messages_hasFileAttachments ON messages (
      conversationId,
      hasFileAttachments,
      received_at
    );
    CREATE INDEX messages_hasVisualMediaAttachments ON messages (
      conversationId,
      hasVisualMediaAttachments,
      received_at
    );
    CREATE TABLE unprocessed(
      id STRING,
      timestamp INTEGER,
      json TEXT
    );
    CREATE INDEX unprocessed_id ON unprocessed (
      id
    );
    CREATE INDEX unprocessed_timestamp ON unprocessed (
      timestamp
    );
  `)}function Ci(e){e.exec(`
    ALTER TABLE messages
      ADD COLUMN expireTimer INTEGER;

    ALTER TABLE messages
      ADD COLUMN expirationStartTimestamp INTEGER;

    ALTER TABLE messages
      ADD COLUMN type STRING;

    CREATE INDEX messages_expiring ON messages (
      expireTimer,
      expirationStartTimestamp,
      expires_at
    );

    UPDATE messages SET
      expirationStartTimestamp = json_extract(json, '$.expirationStartTimestamp'),
      expireTimer = json_extract(json, '$.expireTimer'),
      type = json_extract(json, '$.type');
  `)}function wi(e){e.exec(`
    DROP INDEX messages_expiring;
    DROP INDEX messages_unread;

    CREATE INDEX messages_without_timer ON messages (
      expireTimer,
      expires_at,
      type
    ) WHERE expires_at IS NULL AND expireTimer IS NOT NULL;

    CREATE INDEX messages_unread ON messages (
      conversationId,
      unread
    ) WHERE unread IS NOT NULL;

    ANALYZE;
  `)}function Ti(e){e.exec(`
    CREATE TABLE conversations(
      id STRING PRIMARY KEY ASC,
      json TEXT,

      active_at INTEGER,
      type STRING,
      members TEXT,
      name TEXT,
      profileName TEXT
    );
    CREATE INDEX conversations_active ON conversations (
      active_at
    ) WHERE active_at IS NOT NULL;

    CREATE INDEX conversations_type ON conversations (
      type
    ) WHERE type IS NOT NULL;
  `)}function Ei(e){e.exec(`
    -- key-value, ids are strings, one extra column
    CREATE TABLE sessions(
      id STRING PRIMARY KEY ASC,
      number STRING,
      json TEXT
    );
    CREATE INDEX sessions_number ON sessions (
      number
    ) WHERE number IS NOT NULL;
    -- key-value, ids are strings
    CREATE TABLE groups(
      id STRING PRIMARY KEY ASC,
      json TEXT
    );
    CREATE TABLE identityKeys(
      id STRING PRIMARY KEY ASC,
      json TEXT
    );
    CREATE TABLE items(
      id STRING PRIMARY KEY ASC,
      json TEXT
    );
    -- key-value, ids are integers
    CREATE TABLE preKeys(
      id INTEGER PRIMARY KEY ASC,
      json TEXT
    );
    CREATE TABLE signedPreKeys(
      id INTEGER PRIMARY KEY ASC,
      json TEXT
    );
  `)}function Di(e){e.exec(`
    -- SQLite has been coercing our STRINGs into numbers, so we force it with TEXT
    -- We create a new table then copy the data into it, since we can't modify columns
    DROP INDEX sessions_number;
    ALTER TABLE sessions RENAME TO sessions_old;

    CREATE TABLE sessions(
      id TEXT PRIMARY KEY,
      number TEXT,
      json TEXT
    );
    CREATE INDEX sessions_number ON sessions (
      number
    ) WHERE number IS NOT NULL;
    INSERT INTO sessions(id, number, json)
      SELECT '+' || id, number, json FROM sessions_old;
    DROP TABLE sessions_old;
  `)}function Oi(e){e.exec(`
    -- First, we pull a new body field out of the message table's json blob
    ALTER TABLE messages
      ADD COLUMN body TEXT;
    UPDATE messages SET body = json_extract(json, '$.body');

    -- Then we create our full-text search table and populate it
    CREATE VIRTUAL TABLE messages_fts
      USING fts5(id UNINDEXED, body);

    INSERT INTO messages_fts(id, body)
      SELECT id, body FROM messages;

    -- Then we set up triggers to keep the full-text search table up to date
    CREATE TRIGGER messages_on_insert AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts (
        id,
        body
      ) VALUES (
        new.id,
        new.body
      );
    END;
    CREATE TRIGGER messages_on_delete AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE id = old.id;
    END;
    CREATE TRIGGER messages_on_update AFTER UPDATE ON messages BEGIN
      DELETE FROM messages_fts WHERE id = old.id;
      INSERT INTO messages_fts(
        id,
        body
      ) VALUES (
        new.id,
        new.body
      );
    END;
  `)}function ki(e){e.exec(`
    CREATE TABLE attachment_downloads(
      id STRING primary key,
      timestamp INTEGER,
      pending INTEGER,
      json TEXT
    );

    CREATE INDEX attachment_downloads_timestamp
      ON attachment_downloads (
        timestamp
    ) WHERE pending = 0;
    CREATE INDEX attachment_downloads_pending
      ON attachment_downloads (
        pending
    ) WHERE pending != 0;
  `)}function Ai(e){e.exec(`
    DROP INDEX unprocessed_id;
    DROP INDEX unprocessed_timestamp;
    ALTER TABLE unprocessed RENAME TO unprocessed_old;

    CREATE TABLE unprocessed(
      id STRING,
      timestamp INTEGER,
      version INTEGER,
      attempts INTEGER,
      envelope TEXT,
      decrypted TEXT,
      source TEXT,
      sourceDevice TEXT,
      serverTimestamp INTEGER
    );

    CREATE INDEX unprocessed_id ON unprocessed (
      id
    );
    CREATE INDEX unprocessed_timestamp ON unprocessed (
      timestamp
    );

    INSERT INTO unprocessed (
      id,
      timestamp,
      version,
      attempts,
      envelope,
      decrypted,
      source,
      sourceDevice,
      serverTimestamp
    ) SELECT
      id,
      timestamp,
      json_extract(json, '$.version'),
      json_extract(json, '$.attempts'),
      json_extract(json, '$.envelope'),
      json_extract(json, '$.decrypted'),
      json_extract(json, '$.source'),
      json_extract(json, '$.sourceDevice'),
      json_extract(json, '$.serverTimestamp')
    FROM unprocessed_old;

    DROP TABLE unprocessed_old;
  `)}function ji(e){e.exec(`
    DROP TABLE groups;
  `)}function Mi(e){e.exec(`
    CREATE TABLE sticker_packs(
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL,

      author STRING,
      coverStickerId INTEGER,
      createdAt INTEGER,
      downloadAttempts INTEGER,
      installedAt INTEGER,
      lastUsed INTEGER,
      status STRING,
      stickerCount INTEGER,
      title STRING
    );

    CREATE TABLE stickers(
      id INTEGER NOT NULL,
      packId TEXT NOT NULL,

      emoji STRING,
      height INTEGER,
      isCoverOnly INTEGER,
      lastUsed INTEGER,
      path STRING,
      width INTEGER,

      PRIMARY KEY (id, packId),
      CONSTRAINT stickers_fk
        FOREIGN KEY (packId)
        REFERENCES sticker_packs(id)
        ON DELETE CASCADE
    );

    CREATE INDEX stickers_recents
      ON stickers (
        lastUsed
    ) WHERE lastUsed IS NOT NULL;

    CREATE TABLE sticker_references(
      messageId STRING,
      packId TEXT,
      CONSTRAINT sticker_references_fk
        FOREIGN KEY(packId)
        REFERENCES sticker_packs(id)
        ON DELETE CASCADE
    );
  `)}function Ni(e){e.exec(`
    ALTER TABLE sticker_packs ADD COLUMN attemptedStatus STRING;
  `)}function Pi(e){e.exec(`
    CREATE TABLE emojis(
      shortName STRING PRIMARY KEY,
      lastUsage INTEGER
    );

    CREATE INDEX emojis_lastUsage
      ON emojis (
        lastUsage
    );
  `)}function Fi(e){e.exec(`
    -- SQLite has again coerced our STRINGs into numbers, so we force it with TEXT
    -- We create a new table then copy the data into it, since we can't modify columns

    DROP INDEX emojis_lastUsage;
    ALTER TABLE emojis RENAME TO emojis_old;

    CREATE TABLE emojis(
      shortName TEXT PRIMARY KEY,
      lastUsage INTEGER
    );
    CREATE INDEX emojis_lastUsage
      ON emojis (
        lastUsage
    );

    DELETE FROM emojis WHERE shortName = 1;
    INSERT INTO emojis(shortName, lastUsage)
      SELECT shortName, lastUsage FROM emojis_old;

    DROP TABLE emojis_old;
  `)}function Ii(e){e.exec(`
    ALTER TABLE messages
    ADD COLUMN messageTimer INTEGER;
    ALTER TABLE messages
    ADD COLUMN messageTimerStart INTEGER;
    ALTER TABLE messages
    ADD COLUMN messageTimerExpiresAt INTEGER;
    ALTER TABLE messages
    ADD COLUMN isErased INTEGER;

    CREATE INDEX messages_message_timer ON messages (
      messageTimer,
      messageTimerStart,
      messageTimerExpiresAt,
      isErased
    ) WHERE messageTimer IS NOT NULL;

    -- Updating full-text triggers to avoid anything with a messageTimer set

    DROP TRIGGER messages_on_insert;
    DROP TRIGGER messages_on_delete;
    DROP TRIGGER messages_on_update;

    CREATE TRIGGER messages_on_insert AFTER INSERT ON messages
    WHEN new.messageTimer IS NULL
    BEGIN
      INSERT INTO messages_fts (
        id,
        body
      ) VALUES (
        new.id,
        new.body
      );
    END;
    CREATE TRIGGER messages_on_delete AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE id = old.id;
    END;
    CREATE TRIGGER messages_on_update AFTER UPDATE ON messages
    WHEN new.messageTimer IS NULL
    BEGIN
      DELETE FROM messages_fts WHERE id = old.id;
      INSERT INTO messages_fts(
        id,
        body
      ) VALUES (
        new.id,
        new.body
      );
    END;
  `)}function Li(e,t){try{e.exec(`
      ALTER TABLE messages
      ADD COLUMN isViewOnce INTEGER;

      DROP INDEX messages_message_timer;
    `)}catch{t.info(`Message table already had isViewOnce column`)}e.exec(`DROP INDEX IF EXISTS messages_view_once;`),e.exec(`
    CREATE INDEX messages_view_once ON messages (
      isErased
    ) WHERE isViewOnce = 1;

    -- Updating full-text triggers to avoid anything with isViewOnce = 1

    DROP TRIGGER messages_on_insert;
    DROP TRIGGER messages_on_update;

    CREATE TRIGGER messages_on_insert AFTER INSERT ON messages
    WHEN new.isViewOnce != 1
    BEGIN
      INSERT INTO messages_fts (
        id,
        body
      ) VALUES (
        new.id,
        new.body
      );
    END;
    CREATE TRIGGER messages_on_update AFTER UPDATE ON messages
    WHEN new.isViewOnce != 1
    BEGIN
      DELETE FROM messages_fts WHERE id = old.id;
      INSERT INTO messages_fts(
        id,
        body
      ) VALUES (
        new.id,
        new.body
      );
    END;
  `)}function Ri(e){e.exec(`
    -- Delete and rebuild full-text search index to capture everything

    DELETE FROM messages_fts;
    INSERT INTO messages_fts(messages_fts) VALUES('rebuild');

    INSERT INTO messages_fts(id, body)
    SELECT id, body FROM messages WHERE isViewOnce IS NULL OR isViewOnce != 1;

    -- Fixing full-text triggers

    DROP TRIGGER messages_on_insert;
    DROP TRIGGER messages_on_update;

    CREATE TRIGGER messages_on_insert AFTER INSERT ON messages
    WHEN new.isViewOnce IS NULL OR new.isViewOnce != 1
    BEGIN
      INSERT INTO messages_fts (
        id,
        body
      ) VALUES (
        new.id,
        new.body
      );
    END;
    CREATE TRIGGER messages_on_update AFTER UPDATE ON messages
    WHEN new.isViewOnce IS NULL OR new.isViewOnce != 1
    BEGIN
      DELETE FROM messages_fts WHERE id = old.id;
      INSERT INTO messages_fts(
        id,
        body
      ) VALUES (
        new.id,
        new.body
      );
    END;
  `)}function zi(e){e.exec(`
    ALTER TABLE conversations
    ADD COLUMN profileFamilyName TEXT;
    ALTER TABLE conversations
    ADD COLUMN profileFullName TEXT;

    -- Preload new field with the profileName we already have
    UPDATE conversations SET profileFullName = profileName;
  `)}function Bi(e){let n=e.prepare(`SELECT * FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'messages'`).all();for(let t of n)e.exec(`DROP TRIGGER ${t.name}`);e.exec(`
    ALTER TABLE conversations ADD COLUMN e164 TEXT;
    ALTER TABLE conversations ADD COLUMN uuid TEXT;
    ALTER TABLE conversations ADD COLUMN groupId TEXT;
    ALTER TABLE messages ADD COLUMN sourceUuid TEXT;
    ALTER TABLE sessions RENAME COLUMN number TO conversationId;
    CREATE INDEX conversations_e164 ON conversations(e164);
    CREATE INDEX conversations_uuid ON conversations(uuid);
    CREATE INDEX conversations_groupId ON conversations(groupId);
    CREATE INDEX messages_sourceUuid on messages(sourceUuid);

    -- Migrate existing IDs
    UPDATE conversations SET e164 = '+' || id WHERE type = 'private';
    UPDATE conversations SET groupId = id WHERE type = 'group';
  `);let r=e.prepare(`SELECT * FROM conversations WHERE type = 'group' AND members IS NULL;`).all();for(let t of r){let n=JSON.parse(t.json);(!n.members||!n.members.length)&&(e.prepare(`DELETE FROM conversations WHERE id = $id;`).run({id:n.id}),e.prepare(`DELETE FROM messages WHERE conversationId = $id;`).run({id:n.id}))}let i=e.prepare(`SELECT * FROM conversations;`).all(),a=xi(i,`id`);for(let n of i){let r=n.id,i=t.G();a[r].id=i;let o={id:i};n.type===`private`?o.e164=`+${r}`:n.type===`group`&&(o.groupId=r);let s=JSON.stringify(o);e.prepare(`
      UPDATE conversations
      SET id = $newId, json = JSON_PATCH(json, $patch)
      WHERE id = $oldId
      `).run({newId:i,oldId:r,patch:s});let c=JSON.stringify({conversationId:i});e.prepare(`
      UPDATE messages
      SET conversationId = $newId, json = JSON_PATCH(json, $patch)
      WHERE conversationId = $oldId
      `).run({newId:i,oldId:r,patch:c})}e.prepare(`
      SELECT id, members, json FROM conversations WHERE type = 'group';
      `).all().forEach(n=>{let r=n.members.split(/\s?\+/).filter(Boolean),i=[];for(let n of r){let r=a[n];if(r)i.push(r.id);else{let r=t.G(),a={id:r,e164:n,type:`private`,version:2,unreadCount:0,verified:0,inbox_position:0,isPinned:!1,lastMessageDeletedForEveryone:!1,markedUnread:!1,messageCount:0,sentMessageCount:0,profileSharing:!1};e.prepare(`
          UPDATE conversations
          SET
            json = $json,
            e164 = $e164,
            type = $type
          WHERE
            id = $id;
          `).run({id:a.id,json:t.Ln(a),e164:a.e164,type:a.type}),i.push(r)}}let o={...t.In(n.json),members:i},s=i.join(` `);e.prepare(`
      UPDATE conversations
      SET members = $newMembersValue, json = $newJsonValue
      WHERE id = $id
      `).run({id:n.id,newMembersValue:s,newJsonValue:t.Ln(o)})});let o=e.prepare(`SELECT * FROM sessions;`).all();for(let n of o){let r=JSON.parse(n.json),i=a[r.number.substr(1)];i&&(r.conversationId=i.id,r.id=`${r.conversationId}.${r.deviceId}`),delete r.number,e.prepare(`
      UPDATE sessions
      SET id = $newId, json = $newJson, conversationId = $newConversationId
      WHERE id = $oldId
      `).run({newId:r.id,newJson:t.Ln(r),oldId:n.id,newConversationId:r.conversationId})}let s=e.prepare(`SELECT * FROM identityKeys;`).all();for(let n of s){let r=JSON.parse(n.json);r.id=a[r.id],e.prepare(`
      UPDATE identityKeys
      SET id = $newId, json = $newJson
      WHERE id = $oldId
      `).run({newId:r.id,newJson:t.Ln(r),oldId:n.id})}for(let t of n)e.exec(t.sql)}function Vi(e){e.exec(`
    UPDATE conversations
    SET json = json_set(
      json,
      '$.messageCount',
      (SELECT count(*) FROM messages WHERE messages.conversationId = conversations.id)
    );
    UPDATE conversations
    SET json = json_set(
      json,
      '$.sentMessageCount',
      (SELECT count(*) FROM messages WHERE messages.conversationId = conversations.id AND messages.type = 'outgoing')
    );
  `)}function Hi(e){e.exec(`
    ALTER TABLE unprocessed
      ADD COLUMN sourceUuid STRING;
  `)}function Ui(e){e.exec(`
    -- Remove triggers which keep full-text search up to date
    DROP TRIGGER messages_on_insert;
    DROP TRIGGER messages_on_update;
    DROP TRIGGER messages_on_delete;
  `)}function Wi(e){e.exec(`
    ALTER TABLE conversations
    ADD COLUMN profileLastFetchedAt INTEGER;
  `)}function Gi(e){e.exec(`
    ALTER TABLE messages
    RENAME TO old_messages
  `);for(let t of[`messages_expires_at`,`messages_receipt`,`messages_schemaVersion`,`messages_conversation`,`messages_duplicate_check`,`messages_hasAttachments`,`messages_hasFileAttachments`,`messages_hasVisualMediaAttachments`,`messages_without_timer`,`messages_unread`,`messages_view_once`,`messages_sourceUuid`])e.exec(`DROP INDEX IF EXISTS ${t};`);e.exec(`
    --
    -- Create a new table with a different primary key
    --

    CREATE TABLE messages(
      rowid INTEGER PRIMARY KEY ASC,
      id STRING UNIQUE,
      json TEXT,
      unread INTEGER,
      expires_at INTEGER,
      sent_at INTEGER,
      schemaVersion INTEGER,
      conversationId STRING,
      received_at INTEGER,
      source STRING,
      sourceDevice STRING,
      hasAttachments INTEGER,
      hasFileAttachments INTEGER,
      hasVisualMediaAttachments INTEGER,
      expireTimer INTEGER,
      expirationStartTimestamp INTEGER,
      type STRING,
      body TEXT,
      messageTimer INTEGER,
      messageTimerStart INTEGER,
      messageTimerExpiresAt INTEGER,
      isErased INTEGER,
      isViewOnce INTEGER,
      sourceUuid TEXT);

    -- Create index in lieu of old PRIMARY KEY
    CREATE INDEX messages_id ON messages (id ASC);

    --
    -- Recreate indices
    --

    CREATE INDEX messages_expires_at ON messages (expires_at);

    CREATE INDEX messages_receipt ON messages (sent_at);

    CREATE INDEX messages_schemaVersion ON messages (schemaVersion);

    CREATE INDEX messages_conversation ON messages
      (conversationId, received_at);

    CREATE INDEX messages_duplicate_check ON messages
      (source, sourceDevice, sent_at);

    CREATE INDEX messages_hasAttachments ON messages
      (conversationId, hasAttachments, received_at);

    CREATE INDEX messages_hasFileAttachments ON messages
      (conversationId, hasFileAttachments, received_at);

    CREATE INDEX messages_hasVisualMediaAttachments ON messages
      (conversationId, hasVisualMediaAttachments, received_at);

    CREATE INDEX messages_without_timer ON messages
      (expireTimer, expires_at, type)
      WHERE expires_at IS NULL AND expireTimer IS NOT NULL;

    CREATE INDEX messages_unread ON messages
      (conversationId, unread) WHERE unread IS NOT NULL;

    CREATE INDEX messages_view_once ON messages
      (isErased) WHERE isViewOnce = 1;

    CREATE INDEX messages_sourceUuid on messages(sourceUuid);

    -- New index for searchMessages
    CREATE INDEX messages_searchOrder on messages(received_at, sent_at);

    --
    -- Re-create messages_fts and add triggers
    --

    DROP TABLE messages_fts;

    CREATE VIRTUAL TABLE messages_fts USING fts5(body);

    CREATE TRIGGER messages_on_insert AFTER INSERT ON messages
    WHEN new.isViewOnce IS NULL OR new.isViewOnce != 1
    BEGIN
      INSERT INTO messages_fts
      (rowid, body)
      VALUES
      (new.rowid, new.body);
    END;

    CREATE TRIGGER messages_on_delete AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
    END;

    CREATE TRIGGER messages_on_update AFTER UPDATE ON messages
    WHEN new.isViewOnce IS NULL OR new.isViewOnce != 1
    BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
      INSERT INTO messages_fts
      (rowid, body)
      VALUES
      (new.rowid, new.body);
    END;

    --
    -- Copy data over
    --

    INSERT INTO messages
    (
      id, json, unread, expires_at, sent_at, schemaVersion, conversationId,
      received_at, source, sourceDevice, hasAttachments, hasFileAttachments,
      hasVisualMediaAttachments, expireTimer, expirationStartTimestamp, type,
      body, messageTimer, messageTimerStart, messageTimerExpiresAt, isErased,
      isViewOnce, sourceUuid
    )
    SELECT
      id, json, unread, expires_at, sent_at, schemaVersion, conversationId,
      received_at, source, sourceDevice, hasAttachments, hasFileAttachments,
      hasVisualMediaAttachments, expireTimer, expirationStartTimestamp, type,
      body, messageTimer, messageTimerStart, messageTimerExpiresAt, isErased,
      isViewOnce, sourceUuid
    FROM old_messages;

    -- Drop old database
    DROP TABLE old_messages;
  `)}function Ki(e){e.exec(`
    DROP TRIGGER messages_on_insert;
    DROP TRIGGER messages_on_update;

    CREATE TRIGGER messages_on_insert AFTER INSERT ON messages
    WHEN new.isViewOnce IS NULL OR new.isViewOnce != 1
    BEGIN
      INSERT INTO messages_fts
      (rowid, body)
      VALUES
      (new.rowid, new.body);
    END;

    CREATE TRIGGER messages_on_update AFTER UPDATE ON messages
    WHEN new.body != old.body AND
      (new.isViewOnce IS NULL OR new.isViewOnce != 1)
    BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
      INSERT INTO messages_fts
      (rowid, body)
      VALUES
      (new.rowid, new.body);
    END;
  `)}function qi(e){e.exec(`
    DELETE FROM messages_fts WHERE rowid IN
      (SELECT rowid FROM messages WHERE body IS NULL);

    DROP TRIGGER messages_on_update;

    CREATE TRIGGER messages_on_update AFTER UPDATE ON messages
    WHEN
      new.body IS NULL OR
      ((old.body IS NULL OR new.body != old.body) AND
       (new.isViewOnce IS NULL OR new.isViewOnce != 1))
    BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
      INSERT INTO messages_fts
      (rowid, body)
      VALUES
      (new.rowid, new.body);
    END;

    CREATE TRIGGER messages_on_view_once_update AFTER UPDATE ON messages
    WHEN
      new.body IS NOT NULL AND new.isViewOnce = 1
    BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
    END;
  `)}function Ji(e){e.exec(`
    CREATE TABLE jobs(
      id TEXT PRIMARY KEY,
      queueType TEXT STRING NOT NULL,
      timestamp INTEGER NOT NULL,
      data STRING TEXT
    );

    CREATE INDEX jobs_timestamp ON jobs (timestamp);
  `)}function Yi(e){e.exec(`
    CREATE TABLE reactions(
      conversationId STRING,
      emoji STRING,
      fromId STRING,
      messageReceivedAt INTEGER,
      targetAuthorUuid STRING,
      targetTimestamp INTEGER,
      unread INTEGER
    );

    CREATE INDEX reactions_unread ON reactions (
      unread,
      conversationId
    );

    CREATE INDEX reaction_identifier ON reactions (
      emoji,
      targetAuthorUuid,
      targetTimestamp
    );
  `)}function Xi(e){e.exec(`
    CREATE TABLE senderKeys(
      id TEXT PRIMARY KEY NOT NULL,
      senderId TEXT NOT NULL,
      distributionId TEXT NOT NULL,
      data BLOB NOT NULL,
      lastUpdatedDate NUMBER NOT NULL
    );
  `)}function Zi(e){e.exec(`
    DROP INDEX unprocessed_id;
    DROP INDEX unprocessed_timestamp;
    ALTER TABLE unprocessed RENAME TO unprocessed_old;

    CREATE TABLE unprocessed(
      id STRING PRIMARY KEY ASC,
      timestamp INTEGER,
      version INTEGER,
      attempts INTEGER,
      envelope TEXT,
      decrypted TEXT,
      source TEXT,
      sourceDevice TEXT,
      serverTimestamp INTEGER,
      sourceUuid STRING
    );

    CREATE INDEX unprocessed_timestamp ON unprocessed (
      timestamp
    );

    INSERT OR REPLACE INTO unprocessed
      (id, timestamp, version, attempts, envelope, decrypted, source,
       sourceDevice, serverTimestamp, sourceUuid)
    SELECT
      id, timestamp, version, attempts, envelope, decrypted, source,
       sourceDevice, serverTimestamp, sourceUuid
    FROM unprocessed_old;

    DROP TABLE unprocessed_old;
  `)}function Qi(e){e.exec(`
    ALTER TABLE messages
    ADD COLUMN serverGuid STRING NULL;

    ALTER TABLE unprocessed
    ADD COLUMN serverGuid STRING NULL;
  `)}function $i(e){e.exec(`
    -- These indexes should exist, but we add "IF EXISTS" for safety.
    DROP INDEX IF EXISTS messages_expires_at;
    DROP INDEX IF EXISTS messages_without_timer;

    ALTER TABLE messages
    ADD COLUMN
    expiresAt INT
    GENERATED ALWAYS
    AS (expirationStartTimestamp + (expireTimer * 1000));

    CREATE INDEX message_expires_at ON messages (
      expiresAt
    );

    CREATE INDEX outgoing_messages_without_expiration_start_timestamp ON messages (
      expireTimer, expirationStartTimestamp, type
    )
    WHERE expireTimer IS NOT NULL AND expirationStartTimestamp IS NULL;
  `)}function ea(e){e.exec(`
    -- This index should exist, but we add "IF EXISTS" for safety.
    DROP INDEX IF EXISTS outgoing_messages_without_expiration_start_timestamp;

    CREATE INDEX messages_unexpectedly_missing_expiration_start_timestamp ON messages (
      expireTimer, expirationStartTimestamp, type
    )
    WHERE expireTimer IS NOT NULL AND expirationStartTimestamp IS NULL;
  `)}function ta(e){e.exec(`
    CREATE INDEX expiring_message_by_conversation_and_received_at
    ON messages
    (
      expirationStartTimestamp,
      expireTimer,
      conversationId,
      received_at
    );
  `)}function na(){}function ra(e){e.exec(`
    -- Create send log primary table

    CREATE TABLE sendLogPayloads(
      id INTEGER PRIMARY KEY ASC,

      timestamp INTEGER NOT NULL,
      contentHint INTEGER NOT NULL,
      proto BLOB NOT NULL
    );

    CREATE INDEX sendLogPayloadsByTimestamp ON sendLogPayloads (timestamp);

    -- Create send log recipients table with foreign key relationship to payloads

    CREATE TABLE sendLogRecipients(
      payloadId INTEGER NOT NULL,

      recipientUuid STRING NOT NULL,
      deviceId INTEGER NOT NULL,

      PRIMARY KEY (payloadId, recipientUuid, deviceId),

      CONSTRAINT sendLogRecipientsForeignKey
        FOREIGN KEY (payloadId)
        REFERENCES sendLogPayloads(id)
        ON DELETE CASCADE
    );

    CREATE INDEX sendLogRecipientsByRecipient
      ON sendLogRecipients (recipientUuid, deviceId);

    -- Create send log messages table with foreign key relationship to payloads

    CREATE TABLE sendLogMessageIds(
      payloadId INTEGER NOT NULL,

      messageId STRING NOT NULL,

      PRIMARY KEY (payloadId, messageId),

      CONSTRAINT sendLogMessageIdsForeignKey
        FOREIGN KEY (payloadId)
        REFERENCES sendLogPayloads(id)
        ON DELETE CASCADE
    );

    CREATE INDEX sendLogMessageIdsByMessage
      ON sendLogMessageIds (messageId);

    -- Recreate messages table delete trigger with send log support

    DROP TRIGGER messages_on_delete;

    CREATE TRIGGER messages_on_delete AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE rowid = old.rowid;
      DELETE FROM sendLogPayloads WHERE id IN (
        SELECT payloadId FROM sendLogMessageIds
        WHERE messageId = old.id
      );
    END;

    --- Add messageId column to reactions table to properly track proto associations

    ALTER TABLE reactions ADD column messageId STRING;
  `)}function ia(e){e.exec(`
    DROP INDEX IF EXISTS messages_duplicate_check;

    ALTER TABLE messages
      RENAME COLUMN sourceDevice TO deprecatedSourceDevice;
    ALTER TABLE messages
      ADD COLUMN sourceDevice INTEGER;

    UPDATE messages
    SET
      sourceDevice = CAST(deprecatedSourceDevice AS INTEGER),
      deprecatedSourceDevice = NULL;

    ALTER TABLE unprocessed
      RENAME COLUMN sourceDevice TO deprecatedSourceDevice;
    ALTER TABLE unprocessed
      ADD COLUMN sourceDevice INTEGER;

    UPDATE unprocessed
    SET
      sourceDevice = CAST(deprecatedSourceDevice AS INTEGER),
      deprecatedSourceDevice = NULL;
  `)}function aa(e){e.exec(`ALTER TABLE messages RENAME COLUMN unread TO readStatus;`)}function oa(e){e.exec(`
    CREATE TABLE groupCallRings(
      ringId INTEGER PRIMARY KEY,
      isActive INTEGER NOT NULL,
      createdAt INTEGER NOT NULL
    );
    `)}const j=[{version:1,update:Si},{version:2,update:Ci},{version:3,update:wi},{version:4,update:Ti},{version:6,update:Ei},{version:7,update:Di},{version:8,update:Oi},{version:9,update:ki},{version:10,update:Ai},{version:11,update:ji},{version:12,update:Mi},{version:13,update:Ni},{version:14,update:Pi},{version:15,update:Fi},{version:16,update:Ii},{version:17,update:Li},{version:18,update:Ri},{version:19,update:zi},{version:20,update:Bi},{version:21,update:Vi},{version:22,update:Hi},{version:23,update:Ui},{version:24,update:Wi},{version:25,update:Gi},{version:26,update:Ki},{version:27,update:qi},{version:28,update:Ji},{version:29,update:Yi},{version:30,update:Xi},{version:31,update:Zi},{version:32,update:Qi},{version:33,update:$i},{version:34,update:ea},{version:35,update:ta},{version:36,update:na},{version:37,update:ra},{version:38,update:ia},{version:39,update:aa},{version:40,update:oa},{version:41,update:v},{version:42,update:y},{version:43,update:x},{version:44,update:S},{version:45,update:ee},{version:46,update:te},{version:47,update:C},{version:48,update:ne},{version:49,update:re},{version:50,update:ie},{version:51,update:ae},{version:52,update:oe},{version:53,update:se},{version:54,update:ce},{version:55,update:le},{version:56,update:ue},{version:57,update:de},{version:58,update:fe},{version:59,update:w},{version:60,update:pe},{version:61,update:me},{version:62,update:he},{version:63,update:ge},{version:64,update:_e},{version:65,update:ve},{version:66,update:ye},{version:67,update:be},{version:68,update:xe},{version:69,update:Se},{version:70,update:Ce},{version:71,update:we},{version:72,update:Te},{version:73,update:Ee},{version:74,update:De},{version:75,update:Oe},{version:76,update:ke},{version:77,update:Ae},{version:78,update:je},{version:79,update:Me},{version:80,update:Ne},{version:81,update:Pe},{version:82,update:Fe},{version:83,update:Ie},{version:84,update:Le},{version:85,update:Re},{version:86,update:ze},{version:87,update:He},{version:88,update:Ue},{version:89,update:st},{version:90,update:lt},{version:91,update:ut},{version:920,update:Be},{version:930,update:dt},{version:940,update:ft},{version:950,update:pt},{version:960,update:mt},{version:970,update:vt},{version:980,update:yt},{version:990,update:bt},{version:1e3,update:wt},{version:1010,update:Tt},{version:1020,update:Et},{version:1030,update:Dt},{version:1040,update:kt},{version:1050,update:At},{version:1060,update:jt},{version:1070,update:Mt},{version:1080,update:Nt},{version:1090,update:Pt},{version:1100,update:Ft},{version:1110,update:It},{version:1120,update:Lt},{version:1130,update:Rt},{version:1140,update:zt},{version:1150,update:Bt},{version:1160,update:Ut},{version:1170,update:Wt},{version:1180,update:Gt},{version:1190,update:Kt},{version:1200,update:qt},{version:1210,update:Jt},{version:1220,update:ln},{version:1230,update:un},{version:1240,update:dn},{version:1250,update:fn},{version:1260,update:pn},{version:1270,update:mn},{version:1280,update:hn},{version:1290,update:gn},{version:1300,update:_n},{version:1310,update:vn},{version:1320,update:yn},{version:1330,update:bn},{version:1340,update:xn},{version:1350,update:Sn},{version:1360,update:Cn},{version:1370,update:wn},{version:1380,update:Tn},{version:1390,update:En},{version:1400,update:Dn},{version:1410,update:On},{version:1420,update:kn},{version:1430,update:An},{version:1440,update:jn},{version:1450,update:Mn},{version:1460,update:Nn},{version:1470,update:Pn},{version:1480,update:Fn},{version:1490,update:In},{version:1500,update:zn},{version:1510,update:Bn},{version:1520,update:Vn},{version:1530,update:Hn},{version:1540,update:Un},{version:1550,update:Wn},{version:1560,update:Gn},{version:1561,update:Kn},{version:1570,update:qn},{version:1580,update:Jn},{version:1590,update:Yn},{version:1600,update:Xn},{version:1610,update:Zn},{version:1620,update:Qn},{version:1630,update:rr},{version:1640,update:ir},{version:1650,update:ar},{version:1660,update:or},{version:1670,update:sr},{version:1680,update:lr},{version:1690,update:ur},{version:1700,update:mr},{version:1710,update:hr},{version:1720,update:xr},{version:1730,update:Sr},{version:1740,update:Cr},{version:1750,update:jr},{version:1760,update:Mr},{version:1770,update:Ir},{version:1780,update:Lr},{version:1790,update:Rr},{version:1800,update:zr},{version:1810,update:Br},{version:1820,update:Vr},{version:1830,update:Ur},{version:1840,update:Wr},{version:1850,update:qr},{version:1860,update:Jr},{version:1870,update:bi}];var sa=class extends Error{name=`DBVersionFromFutureError`};function ca(e,t){e.prepare(`
      SELECT v FROM messages_fts_config WHERE k is 'secure-delete';
    `,{pluck:!0}).get()!==1&&(t.info(`enableFTS5SecureDelete: enabling`),e.exec(`
      -- Enable secure-delete
      INSERT INTO messages_fts
      (messages_fts, rank)
      VALUES
      ('secure-delete', 1);
    `))}function la(e,n,r){let i=t.Mn(e),a=t.jn(e),o=t.Pn(e),s=t.Nn(e),c=j[j.length-1]?.version;t.ca(c,`Missing MAX_VERSION`);for(let e=1;e<j.length;e+=1){let n=j[e-1]?.version,r=j[e]?.version;if(t.ca(n,`Missing prev`),t.ca(r,`Missing next`),n>=r)throw Error(`Migration versions are not monotonic: ${n} >= ${r}`)}if(n.info(`updateSchema:
`,` Current user_version: ${o};\n`,` Most recent db schema: ${c};\n`,` SQLite version: ${i};\n`,` SQLCipher version: ${a};\n`,` (deprecated) schema_version: ${s};\n`),o>c)throw new sa(`SQL: User version is ${o} but the expected maximum version is ${c}.`);let l=0;for(;l<j.length;)e.transaction(()=>{for(;l<j.length;l+=1){let i=j[l];t.ca(i,`Missing schema`);let{version:a,update:s}=i;if(a<=o)continue;let c=n.child(`updateSchema(${a})`);if(s(e,c,o,r)===`vacuum`)return c.info(`success, needs vacuum`),e.pragma(`user_version = ${a}`),l+=1,!0;c.info(`success`)}return e.pragma(`user_version = ${c}`),!1})()&&(n.info(`running vacuum`),e.exec(`VACUUM`),n.info(`done running vacuum`));if(ic.ensureMessageInsertTriggersAreEnabled(e),ca(e,n),o!==c){let t=Date.now();e.pragma(`optimize`);let r=Date.now()-t;n.info(`updateSchema: optimize took ${r}ms`)}}t.Fn(),t.Sa(),t.oa();const{groupBy:ua}=h.default,da=n.t(`hydrateMessage`);function fa(e){if(e!=null)return e===1}function M(e,t){return N(e,[t])[0]}function N(e,t){return ha(e,t.map(e=>{let t={...pa(e),hasAttachments:e.hasAttachments===1,hasFileAttachments:e.hasFileAttachments===1,hasVisualMediaAttachments:e.hasVisualMediaAttachments===1};return e.hasUnreadPollVotes===1?{...t,hasUnreadPollVotes:!0}:t}))}function pa(e){let{json:n,id:r,body:i,conversationId:a,expirationStartTimestamp:o,expireTimer:s,isErased:c,isViewOnce:l,mentionsMe:u,received_at:d,received_at_ms:f,schemaVersion:p,serverGuid:m,sent_at:h,source:g,sourceServiceId:_,sourceDevice:v,storyId:y,type:b,readStatus:x,seenStatus:S,timestamp:ee,serverTimestamp:te,unidentifiedDeliveryReceived:C}=e;return{...JSON.parse(n),id:r,body:t.L(i),conversationId:a||``,expirationStartTimestamp:t.L(o),expireTimer:t.L(s),isErased:fa(c),isViewOnce:fa(l),mentionsMe:fa(u),received_at:d||0,received_at_ms:t.L(f),schemaVersion:t.L(p),serverGuid:t.L(m),sent_at:h||0,source:t.L(g),sourceServiceId:t.L(_),sourceDevice:t.L(v),storyId:t.L(y),type:b,readStatus:x??void 0,seenStatus:S??void 0,timestamp:ee||0,serverTimestamp:t.L(te),unidentifiedDeliveryReceived:fa(C)}}function ma(e,n){return t.Cn(e,n,(n,r)=>{let[i,a]=t.Vn`
      SELECT * FROM message_attachments
      WHERE messageId IN (${t.Gn(n)});
    `;return e.prepare(i,{persistent:r}).all(a)})}function ha(e,n){let r=ua(ma(e,n.map(e=>e.id)),`messageId`);return n.map(e=>{let{hasAttachments:n,hasFileAttachments:i,hasVisualMediaAttachments:a,...o}=e,s=r[o.id]??[];if(!s.length)return o.attachments?.length||o.isErased||o.deletedForEveryone||o.isViewOnce||o.type!==`incoming`&&o.type!==`outgoing`||!n&&!i&&!a?o:(da.warn(`Retrieved message that should have attachments but missing message_attachment rows, timestamp: ${o.timestamp}`),{...o,attachments:[{error:!0,size:0,width:a?150:void 0,height:a?150:void 0,contentType:a?t.ha:t.la}]});let c=ua(s,`editHistoryIndex`),l=ga(o,c[-1]??[]);return l.editHistory&&=l.editHistory.map((e,t)=>ga(e,c[t]??[])),l})}function ga(e,t){let n=ua(t,`attachmentType`),r=n.attachment??[],i=n[`long-message`]??[],a=n.quote??[],o=n.preview??[],s=n.contact??[],c=(n.sticker??[]).find(e=>e.orderInMessage===0),l=structuredClone(e);return r.length&&(l.attachments=r.sort((e,t)=>e.orderInMessage-t.orderInMessage).map(P)),i[0]&&(l.bodyAttachment=P(i[0])),l.quote?.attachments.forEach((e,t)=>{let n=a.find(e=>e.orderInMessage===t);n&&(e.thumbnail=P(n))}),l.preview?.forEach((e,t)=>{let n=o.find(e=>e.orderInMessage===t);n&&(e.image=P(n))}),l.contact?.forEach((e,t)=>{let n=s.find(e=>e.orderInMessage===t);n&&e.avatar&&(e.avatar.avatar=P(n))}),l.sticker&&c&&(l.sticker.data=P(c)),l}function P(e){let n=t.B(e);t.ca(n!=null,`must exist`);let{clientUuid:r,size:i,duration:a,contentType:o,plaintextHash:s,path:c,localKey:l,caption:u,blurHash:d,height:f,width:p,digest:m,key:h,downloadPath:g,flags:_,fileName:v,version:y,incrementalMac:b,incrementalMacChunkSize:x,transitCdnKey:S,transitCdnNumber:ee,transitCdnUploadTimestamp:te,transcodingTargetQuality:C,error:ne,pending:re,wasTooBig:ie,isCorrupted:ae,backfillError:oe,storyTextAttachmentJson:se,copiedFromQuotedAttachment:ce,localBackupPath:le,audioWaveform:ue}=n;return{clientUuid:r,size:i,duration:a,contentType:t.ka(o),plaintextHash:s,path:c,localKey:l,caption:u,blurHash:d,height:f,width:p,digest:m,key:h,downloadPath:g,localBackupPath:le,flags:_,fileName:v,version:y,incrementalMac:b,chunkSize:x,cdnKey:S,cdnNumber:ee,uploadTimestamp:te,pending:t.En(re),error:t.En(ne),wasTooBig:t.En(ie),copied:t.En(ce),isCorrupted:t.En(ae),backfillError:t.En(oe),textAttachment:se?t.In(se):void 0,backupCdnNumber:n.backupCdnNumber,...n.thumbnailPath?{thumbnail:{path:n.thumbnailPath,size:n.thumbnailSize??0,contentType:n.thumbnailContentType?t.ka(n.thumbnailContentType):t.ma,localKey:n.thumbnailLocalKey,version:n.thumbnailVersion}}:{},...n.screenshotPath?{screenshot:{path:n.screenshotPath,size:n.screenshotSize??0,contentType:n.screenshotContentType?t.ka(n.screenshotContentType):t.ma,localKey:n.screenshotLocalKey,version:n.screenshotVersion}}:{},...n.backupThumbnailPath?{thumbnailFromBackup:{path:n.backupThumbnailPath,size:n.backupThumbnailSize??0,contentType:n.backupThumbnailContentType?t.ka(n.backupThumbnailContentType):t.ma,localKey:n.backupThumbnailLocalKey,version:n.backupThumbnailVersion}}:{},audioWaveform:ue==null?void 0:Array.from(ue),transcodingTargetQuality:C??void 0}}t.do(),t.qn(),t.Sa();const _a=t.ko({type:t.To(`standard`),mediaName:t.Mo(),data:t.ko({path:t.Mo(),size:t.Oo(),contentType:t.va,keys:t.Mo(),transitCdnInfo:t.ko({cdnKey:t.Mo(),cdnNumber:t.Oo(),uploadTimestamp:t.Oo().optional()}).optional(),version:t.No([t.To(1),t.To(2)]).optional(),localKey:t.Mo().optional()})}),va=t.Mo().refine(e=>e.endsWith(`_thumbnail`)),ya=t.ko({type:t.To(`thumbnail`),mediaName:va,data:t.ko({fullsizePath:t.Mo(),fullsizeSize:t.Oo(),contentType:t.va,version:t.No([t.To(1),t.To(2)]).optional(),localKey:t.Mo().optional()})}),ba=t.ko({receivedAt:t.Oo()}).and(t.Co(`type`,[_a,ya])).and(t.Jn);t.$a(),i.jr(),t.Wi(),i.Y(),i.B(),i.S(),t.Fn(),t.oa(),i.kt(),t.ja();function xa(e,n){let[r,i]=t.Vn`
    SELECT 1
    FROM callLinks
    WHERE roomId = ${n};
  `;return e.prepare(r,{pluck:!0}).get(i)===1}function Sa(e,t){let n=Ca(e,t);if(n)return i.f(n)}function Ca(e,n){let r=e.prepare(`SELECT * FROM callLinks WHERE roomId = $roomId`).get({roomId:n});if(r)return t.Fa(i.K,r)}function wa(e){let[n]=t.Vn`
    SELECT * FROM callLinks;
  `;return e.prepare(n).all().map(e=>i.f(t.Fa(i.K,e)))}function Ta(e,t){let{roomId:n,rootKey:r}=t;ja(n,r);let a=i.h(t);e.prepare(`
    INSERT INTO callLinks (
      roomId,
      rootKey,
      adminKey,
      name,
      restrictions,
      revoked,
      expiration,
      storageID,
      storageVersion,
      storageUnknownFields,
      storageNeedsSync
    ) VALUES (
      $roomId,
      $rootKey,
      $adminKey,
      $name,
      $restrictions,
      $revoked,
      $expiration,
      $storageID,
      $storageVersion,
      $storageUnknownFields,
      $storageNeedsSync
    )
    `).run(a)}function Ea(e,t){Ta(e,t)}function Da(e,t){let{roomId:n,adminKey:r}=t;return e.transaction(()=>{let i=Sa(e,n);return i?r&&r!==i.adminKey?(Aa(e,n,r),{callLink:{...i,adminKey:r},inserted:!1,updated:!0}):{callLink:i,inserted:!1,updated:!1}:(Ea(e,t),{callLink:t,inserted:!0,updated:!1})})()}function Oa(e,t){let{roomId:n,rootKey:r}=t;ja(n,r);let a=i.h(t);e.prepare(`
    UPDATE callLinks
    SET
      adminKey = $adminKey,
      name = $name,
      restrictions = $restrictions,
      revoked = $revoked,
      expiration = $expiration,
      storageID = $storageID,
      storageVersion = $storageVersion,
      storageUnknownFields = $storageUnknownFields,
      storageNeedsSync = $storageNeedsSync
    WHERE roomId = $roomId
    `).run(a)}function ka(e,n,r){let{name:a,restrictions:o,expiration:s,revoked:c}=r,[l,u]=t.Vn`
    UPDATE callLinks
    SET
      name = ${a},
      restrictions = ${t.Pa(i.q,o)},
      expiration = ${s},
      revoked = ${+!!c}
    WHERE roomId = ${n}
    RETURNING *;
  `,d=e.prepare(l).get(u);return t.ca(d,`Expected row to be returned`),i.f(t.Fa(i.K,d))}function Aa(e,t,n){let r=i.H(n);e.prepare(`
     UPDATE callLinks
     SET adminKey = $adminKeyBytes
     WHERE roomId = $roomId;
     `).run({roomId:t,adminKeyBytes:r})}function ja(e,n){let r=p.CallLinkRootKey.parse(n).deriveRoomId();t.ca(e===t.Qi(r),`passed roomId must match roomId derived from root key`)}function Ma(e,n){let[r,a]=t.Vn`
    UPDATE callsHistory
    SET
      status = ${i.ht.Deleted},
      timestamp = ${Date.now()}
    WHERE peerId = ${n}
  `;e.prepare(r).run(a)}function Na(e,n,r){return e.transaction(()=>{let[i,a]=t.Vn`
      DELETE FROM callLinks
      WHERE (adminKey IS NULL AND storageID IS NULL)
      AND roomId = ${n};
    `;if(e.prepare(i).run(a).changes!==0)return!1;let[o,s]=t.Vn`
        UPDATE callLinks
        SET
          deleted = 1,
          deletedAt = ${r},
          storageNeedsSync = 1
        WHERE (adminKey IS NOT NULL OR storageID IS NOT NULL)
        AND deleted IS NOT 1
        AND roomId = ${n};
      `;return e.prepare(o).run(s).changes>0})()}function Pa(e,n){e.transaction(()=>{let[r,a]=t.Vn`
      DELETE FROM callLinks
        WHERE roomId = ${n};
    `;e.prepare(r).run(a);let[o,s]=t.Vn`
      UPDATE callsHistory
      SET
        status = ${i.vt.Deleted},
        timestamp = ${Date.now()}
      WHERE peerId = ${n};
    `;e.prepare(o).run(s)})()}function Fa(e){let n=new Date().getTime();return e.transaction(()=>{let[r,i]=t.Vn`
        UPDATE callLinks
        SET
          deleted = 1,
          deletedAt = ${n},
          storageNeedsSync = 1
        WHERE (adminKey IS NOT NULL OR storageID IS NOT NULL)
        AND deleted IS NOT 1;
      `,a=e.prepare(r).run(i),[o]=t.Vn`
      DELETE FROM callLinks
      WHERE (adminKey IS NULL AND storageID IS NULL);
    `;return e.prepare(o).run(),a.changes>0})()}function Ia(e){let[n]=t.Vn`
    SELECT * FROM callLinks
    WHERE
      (adminKey IS NOT NULL OR storageID IS NOT NULL)
      AND rootKey IS NOT NULL;
  `;return e.prepare(n).all().map(e=>t.Fa(i.K,e))}function La(e){return Ia(e).map(e=>i.f(e))}function Ra(e){let[n,r]=t.Vn`
    DELETE FROM callLinks;
  `;e.prepare(n).run(r)}function za(e){let[n]=t.Vn`
    SELECT *
    FROM defunctCallLinks
    WHERE (adminKey IS NOT NULL OR storageID IS NOT NULL);
  `;return e.prepare(n).all().map(e=>i.g(t.Fa(i.J,e)))}function Ba(e,n){let[r,a]=t.Vn`
    SELECT *
    FROM defunctCallLinks
    WHERE roomId = ${n}
  `,o=e.prepare(r).get(a);if(o)return i.g(t.Fa(i.J,o))}function Va(e,t){let{roomId:n,rootKey:r}=t;ja(n,r);let a=i._(t);e.prepare(`
    INSERT INTO defunctCallLinks (
      roomId,
      rootKey,
      adminKey,
      addedAt,
      storageID,
      storageVersion,
      storageUnknownFields,
      storageNeedsSync
    ) VALUES (
      $roomId,
      $rootKey,
      $adminKey,
      $addedAt,
      $storageID,
      $storageVersion,
      $storageUnknownFields,
      $storageNeedsSync
    )
    ON CONFLICT (roomId) DO NOTHING;
    `).run(a)}function Ha(e,t){let{roomId:n,rootKey:r}=t;ja(n,r);let a=i._(t);e.prepare(`
    UPDATE defunctCallLinks
    SET
      addedAt = $addedAt,
      storageID = $storageID,
      storageVersion = $storageVersion,
      storageUnknownFields = $storageUnknownFields,
      storageNeedsSync = $storageNeedsSync
    WHERE roomId = $roomId
    `).run(a)}function Ua(e){let[n,r]=t.Vn`
    SELECT roomId, addedAt FROM defunctCallLinks
    ORDER BY addedAt ASC
    LIMIT 1
  `;return e.prepare(n).get(r)}function Wa(e,n){let[r,i]=t.Vn`
    DELETE FROM defunctCallLinks
    WHERE roomId = ${n}
  `;return e.prepare(r).run(i).changes>0}function Ga(e,n){let[r,i]=t.Vn`
    DELETE FROM defunctCallLinks
    WHERE addedAt < ${Date.now()-n}
    RETURNING roomId
  `;return e.prepare(r,{pluck:!0}).all(i)}function Ka(e){let[n,r]=t.Vn`
    SELECT roomId, deletedAt FROM callLinks
    WHERE deletedAt > 0
    ORDER BY deletedAt ASC
    LIMIT 1
  `;return e.prepare(n).get(r)}function qa(e,n){let[r,i]=t.Vn`
    DELETE FROM callLinks
    WHERE roomId = ${n}
  `;return e.prepare(r).run(i).changes>0}function Ja(e,n){let[r,i]=t.Vn`
    DELETE FROM callLinks
    WHERE deletedAt > 0
      AND deletedAt < ${Date.now()-n}
    RETURNING roomId
  `;return e.prepare(r,{pluck:!0}).all(i)}t.Fn();function Ya(e){return e.prepare(`SELECT * FROM donationReceipts ORDER BY timestamp DESC;`).all()}function Xa(e,n){let[r,i]=t.Vn`SELECT * FROM donationReceipts WHERE id = ${n}`;return e.prepare(r).get(i)}function Za(e){e.prepare(`DELETE FROM donationReceipts;`).run()}function Qa(e,n){let[r,i]=t.Vn`DELETE FROM donationReceipts WHERE id = ${n};`;e.prepare(r).run(i)}function $a(e,t){e.prepare(`
      INSERT INTO donationReceipts(
        id,
        currencyType,
        paymentAmount,
        timestamp
      ) VALUES (
        $id,
        $currencyType,
        $paymentAmount,
        $timestamp
      );
      `).run(t)}i.nn(),t.Fn(),t.oa(),t.ja();function eo(e,t){e.transaction(()=>{let{combinedEndorsement:n,memberEndorsements:r}=t,{groupId:i}=n;to(e,i),no(e,n),ro(e,r)})()}function to(e,n){let[r,i]=t.Vn`
    DELETE FROM groupSendCombinedEndorsement
    WHERE groupId = ${n};
  `,[a,o]=t.Vn`
    DELETE FROM groupSendMemberEndorsement
    WHERE groupId IS ${n};
  `;e.prepare(r).run(i),e.prepare(a).run(o)}function no(e,n){let{groupId:r,expiration:i,endorsement:a}=n,[o,s]=t.Vn`
    INSERT OR REPLACE INTO groupSendCombinedEndorsement
    (groupId, expiration, endorsement)
    VALUES (${r}, ${i}, ${a});
  `;t.ca(e.prepare(o).run(s).changes===1,`Must update groupSendCombinedEndorsement`)}function ro(e,n){for(let r of n){let{groupId:n,memberAci:i,expiration:a,endorsement:o}=r,[s,c]=t.Vn`
      INSERT OR REPLACE INTO groupSendMemberEndorsement
      (groupId, memberAci, expiration, endorsement)
      VALUES (${n}, ${i}, ${a}, ${o});
    `;t.ca(e.prepare(s).run(c).changes===1,`Must update groupSendMemberEndorsement`)}}function io(e,t){e.transaction(()=>{to(e,t)})()}function ao(e,n){let[r,a]=t.Vn`
    SELECT expiration FROM groupSendCombinedEndorsement
    WHERE groupId IS ${n};
  `,o=e.prepare(r,{pluck:!0}).get(a);return o==null?null:t.Fa(i.$t,o)}function oo(e,n){return e.transaction(()=>{let[r,a]=t.Vn`
      SELECT * FROM groupSendCombinedEndorsement
      WHERE groupId IS ${n}
    `,[o,s]=t.Vn`
      SELECT * FROM groupSendMemberEndorsement
      WHERE groupId IS ${n}
    `,c=e.prepare(r).get(a);return c==null?null:t.Ma(i.en,{combinedEndorsement:c,memberEndorsements:e.prepare(o).all(s)})})()}function so(e,n,r){let[a,o]=t.Vn`
    SELECT * FROM groupSendMemberEndorsement
    WHERE groupId IS ${n}
    AND memberAci IS ${r}
  `,s=e.prepare(a).get(o);return s==null?null:t.Fa(i.tn,s)}t.U(),i.Vt(),t.Fn(),t.oa(),i.Mt();function co(e){return{...e,showOnlyUnread:+!!e.showOnlyUnread,showMutedChats:+!!e.showMutedChats,includeAllIndividualChats:+!!e.includeAllIndividualChats,includeAllGroupChats:+!!e.includeAllGroupChats,includedConversationIds:JSON.stringify(e.includedConversationIds),excludedConversationIds:JSON.stringify(e.excludedConversationIds),storageNeedsSync:+!!e.storageNeedsSync}}function lo(e){return{...e,showOnlyUnread:e.showOnlyUnread===1,showMutedChats:e.showMutedChats===1,includeAllIndividualChats:e.includeAllIndividualChats===1,includeAllGroupChats:e.includeAllGroupChats===1,includedConversationIds:JSON.parse(e.includedConversationIds),excludedConversationIds:JSON.parse(e.excludedConversationIds),storageNeedsSync:e.storageNeedsSync===1}}function uo(e){let[n,r]=t.Vn`
    SELECT * FROM chatFolders
  `;return e.prepare(n).all(r).map(e=>lo(e))}function fo(e){let[n,r]=t.Vn`
    SELECT *
    FROM chatFolders
    WHERE folderType IS NOT ${i.Bt.UNKNOWN}
    AND deletedAtTimestampMs IS 0
    ORDER BY position ASC
  `;return e.prepare(n).all(r).map(e=>{let n=lo(e);return t.ca(i.Pt(n),`Query returned row that is not a current chat folder (${n.id})`),n})}function po(e,n){let[r,i]=t.Vn`
    SELECT * FROM chatFolders
    WHERE id = ${n};
  `,a=e.prepare(r).get(i);return a==null?null:lo(a)}function mo(e,n){let r=co(n),[i,a]=t.Vn`
    INSERT INTO chatFolders (
      id,
      folderType,
      name,
      position,
      showOnlyUnread,
      showMutedChats,
      includeAllIndividualChats,
      includeAllGroupChats,
      includedConversationIds,
      excludedConversationIds,
      deletedAtTimestampMs,
      storageID,
      storageVersion,
      storageUnknownFields,
      storageNeedsSync
    ) VALUES (
      ${r.id},
      ${r.folderType},
      ${r.name},
      ${r.position},
      ${r.showOnlyUnread},
      ${r.showMutedChats},
      ${r.includeAllIndividualChats},
      ${r.includeAllGroupChats},
      ${r.includedConversationIds},
      ${r.excludedConversationIds},
      ${r.deletedAtTimestampMs},
      ${r.storageID},
      ${r.storageVersion},
      ${r.storageUnknownFields},
      ${r.storageNeedsSync}
    )
  `;e.prepare(i).run(a)}function ho(e,t){return e.transaction(()=>{mo(e,t)})()}function go(e){let[n,r]=t.Vn`
    SELECT EXISTS (
      SELECT 1 FROM chatFolders
      WHERE folderType IS ${i.Bt.ALL}
      AND deletedAtTimestampMs IS 0
      LIMIT 1
    )
  `;return e.prepare(n,{pluck:!0}).get(r)===1}function _o(e){return e.transaction(()=>{let n={id:t.G(),...i.Ft,position:0,deletedAtTimestampMs:0,storageID:null,storageVersion:null,storageUnknownFields:null,storageNeedsSync:!0};return Co(e,1),mo(e,n),n})()}function vo(e,n){return e.transaction(()=>{if(t.ca(n.folderType===i.Bt.ALL,`Chat folder must have folderType=ALL`),go(e)){let r=co(n),[a,o]=t.Vn`
        UPDATE chatFolders
        SET
          id = ${r.id},
          position = ${r.position},
          storageID = ${r.storageID},
          storageVersion = ${r.storageVersion},
          storageUnknownFields = ${r.storageUnknownFields},
          storageNeedsSync = ${r.storageNeedsSync}
        WHERE
          folderType = ${i.Bt.ALL}
      `;e.prepare(a).run(o)}else mo(e,n)})()}function yo(e,n){let r=co(n),[i,a]=t.Vn`
    UPDATE chatFolders
    SET
      id = ${r.id},
      folderType = ${r.folderType},
      name = ${r.name},
      position = ${r.position},
      showOnlyUnread = ${r.showOnlyUnread},
      showMutedChats = ${r.showMutedChats},
      includeAllIndividualChats = ${r.includeAllIndividualChats},
      includeAllGroupChats = ${r.includeAllGroupChats},
      includedConversationIds = ${r.includedConversationIds},
      excludedConversationIds = ${r.excludedConversationIds},
      deletedAtTimestampMs = ${r.deletedAtTimestampMs},
      storageID = ${r.storageID},
      storageVersion = ${r.storageVersion},
      storageUnknownFields = ${r.storageUnknownFields},
      storageNeedsSync = ${r.storageNeedsSync}
    WHERE
      id = ${r.id}
  `;e.prepare(i).run(a)}function bo(e,n,r,i){return e.transaction(()=>{let a=po(e,n);t.ca(a!=null,`Missing chat folder for id: ${n}`);let o=new Set(a.includedConversationIds),s=new Set(a.excludedConversationIds);i?(o.add(r),s.delete(r)):(o.delete(r),s.add(r)),yo(e,{...a,includedConversationIds:Array.from(o),excludedConversationIds:Array.from(s),storageNeedsSync:!0})})()}const xo=JSON.stringify([]);function So(e,n,r,a){return e.transaction(()=>{let[o,s]=t.Vn`
      UPDATE chatFolders
      SET
        position = ${i.Lt},
        deletedAtTimestampMs = ${r},
        storageNeedsSync = ${+!!a},
        includedConversationIds = ${xo},
        excludedConversationIds = ${xo}
      WHERE id = ${n}
    `;e.prepare(o).run(s),Co(e,0)})()}function Co(e,n){let[r,i]=t.Vn`
    SELECT id FROM chatFolders
    WHERE deletedAtTimestampMs IS 0
    ORDER BY position ASC
  `;e.prepare(r,{pluck:!0}).all(i).forEach((r,i)=>{let[a,o]=t.Vn`
        UPDATE chatFolders
        SET
          position = ${n+i},
          storageNeedsSync = 1
        WHERE id = ${r}
      `;e.prepare(a).run(o)})}function wo(e,n){return e.transaction(()=>{for(let r of n){let[n,i]=t.Vn`
        UPDATE chatFolders
        SET
          position = ${r.position},
          storageNeedsSync = 1
        WHERE id = ${r.id}
      `;e.prepare(n).run(i)}})()}function To(e,n,r){return e.transaction(()=>{let[i,a]=t.Vn`
      UPDATE chatFolders
      SET deletedAtTimestampMs = ${r}
      WHERE id = ${n}
    `;e.prepare(i).run(a)})()}function Eo(e){let[n,r]=t.Vn`
    SELECT *
    FROM chatFolders
    WHERE deletedAtTimestampMs > 0
    ORDER BY deletedAtTimestampMs ASC
    LIMIT 1
  `,i=e.prepare(n).get(r);return i==null?null:lo(i)}function Do(e,n){let[r,i]=t.Vn`
    DELETE FROM chatFolders
    WHERE deletedAtTimestampMs > 0
      AND deletedAtTimestampMs < ${Date.now()-n}
    RETURNING id
  `;return e.prepare(r,{pluck:!0}).all(i)}function Oo(e,n){let[r,i]=t.Vn`
    DELETE FROM chatFolders
    WHERE id = ${n}
  `;e.prepare(r).run(i)}i.tt(),i.gr(),n.n(),t.Fn();const ko=n.t(`customChatColors`);function Ao(e){let t=e.id;return e.solid==null?e.gradientStart!=null&&e.gradientEnd!=null&&e.gradientAngle!=null&&i.mr.isValid(e.gradientAngle)?{id:t,color:{gradient:{start:e.gradientStart,end:e.gradientEnd,angle:e.gradientAngle}}}:null:{id:t,color:{solid:e.solid}}}function jo(e){return{solid:e.solid??null,gradientStart:e.gradient?.start??null,gradientEnd:e.gradient?.end??null,gradientAngle:e.gradient?.angle??null}}function Mo(e){let[n,r]=t.Vn`
    SELECT * FROM customChatColors
    ORDER BY id ASC
  `,i=e.prepare(n).all(r),a=[];for(let e of i){let t=Ao(e);if(t==null){ko.warn(`getAllCustomChatColors: Skipping invalid color ${e.id}`);continue}a.push(t)}return a}function No(e,n){let{solid:r,gradientStart:i,gradientEnd:a,gradientAngle:o}=jo(n),[s,c]=t.Vn`
    INSERT INTO customChatColors
      (solid, gradientStart, gradientEnd, gradientAngle)
    VALUES
      (${r}, ${i}, ${a}, ${o})
    RETURNING id
  `,l=e.prepare(s).get(c);if(l==null)throw Error(`createCustomChatColor: Failed to insert`);return{id:l.id,color:n}}function Po(e,t){return e.transaction(()=>t.map(t=>No(e,t)))()}function Fo(e,n){let{solid:r,gradientStart:i,gradientEnd:a,gradientAngle:o}=jo(n.color),[s,c]=t.Vn`
    UPDATE customChatColors
    SET
      solid = ${r},
      gradientStart = ${i},
      gradientEnd = ${a},
      gradientAngle = ${o}
    WHERE id = ${n.id}
  `;e.prepare(s).run(c)}function Io(e,n){let[r,i]=t.Vn`
    DELETE FROM customChatColors
    WHERE id = ${n}
  `;e.prepare(r).run(i)}function Lo(e,n,r){if(n==null)return null;let[i,a]=t.Vn`
    SELECT id FROM customChatColors WHERE id = ${n}
  `;return e.prepare(i).get(a)==null?(ko.error(`${r}: Custom chat color ${n} does not exist`),null):n}t.Fn(),t.oa();function Ro(e){return e.defaultCustomChatColorId==null?e.defaultBubbleColorPreset!=null&&i.nt(e.defaultBubbleColorPreset)?{bubbleColorPreset:e.defaultBubbleColorPreset}:null:{customChatColorId:e.defaultCustomChatColorId}}function zo(e){let[n,r]=t.Vn`
    SELECT defaultBubbleColorPreset, defaultCustomChatColorId
    FROM account
    WHERE id = 1
  `,i=e.prepare(n).get(r);return t.ca(i!=null,`getAccount: Missing account row`),{defaultBubbleColor:Ro(i)}}function Bo(e,n){let[r,i]=t.Vn`
    UPDATE account
    SET
      defaultBubbleColorPreset = ${n?.bubbleColorPreset??null},
      defaultCustomChatColorId = ${n?.customChatColorId??null}
    WHERE id = 1
  `,{changes:a}=e.prepare(r).run(i);t.ca(a===1,`updateAccountDefaultBubbleColor: Missing account row`)}t.oa(),t.Fn();function Vo(e,n){let[r,i]=t.Vn`
    SELECT * FROM messages
    WHERE id = ${n}
  `,a=e.prepare(r).get(i);return a==null?null:M(e,a)}function Ho(e,n){let r=Vo(e,n.messageId);return t.ca(r!=null,`Missing message ${n.messageId} for pinned message ${n.id}`),{pinnedMessage:n,message:r}}function Uo(e){let[n,r]=t.Vn`
    SELECT * FROM pinnedMessages;
  `;return e.prepare(n).all(r)}function Wo(e,n){return e.transaction(()=>{let[r,i]=t.Vn`
      SELECT * FROM pinnedMessages
      WHERE conversationId = ${n}
      ORDER BY pinnedAt ASC
    `;return e.prepare(r).all(i).map(t=>Ho(e,t))})()}function Go(e,n){let[r,i]=t.Vn`
    SELECT * FROM pinnedMessages
    WHERE messageId IS ${n}
  `;return e.prepare(r).get(i)??null}function Ko(e,n){let[r,i]=t.Vn`
    INSERT INTO pinnedMessages (
      conversationId,
      messageId,
      pinnedAt,
      expiresAt
    ) VALUES (
      ${n.conversationId},
      ${n.messageId},
      ${n.pinnedAt},
      ${n.expiresAt}
    )
    RETURNING *;
  `,a=e.prepare(r).get(i);return t.ca(a!=null,`createPinnedMessage: Failed to insert`),a}function qo(e,n){let[r,i]=t.Vn`
    DELETE FROM pinnedMessages
    WHERE id = ${n}
  `,a=e.prepare(r).run(i);t.ca(a.changes===1,`deletePinnedMessage: Expected changes: 1, Actual: ${a.changes}`)}function Jo(e,n,r){let[i,a]=t.Vn`
    DELETE FROM pinnedMessages
    WHERE conversationId = ${n}
    AND id NOT IN (
      SELECT id FROM pinnedMessages
      WHERE conversationId = ${n}
      ORDER BY pinnedAt DESC
      LIMIT ${r}
    )
    RETURNING id
  `;return e.prepare(i,{pluck:!0}).all(a)}function Yo(e,t,n){return e.transaction(()=>{let r=Go(e,n.messageId),i;i=r==null?!0:n.pinnedAt>r.pinnedAt;let a=null;if(i){let t=null;r!=null&&(qo(e,r.id),t=r.id),a={inserted:Ko(e,n),replaced:t}}let o=Jo(e,n.conversationId,t);return{change:a,truncated:o}})()}function Xo(e,n){let[r,i]=t.Vn`
    DELETE FROM pinnedMessages
    WHERE messageId = ${n}
    RETURNING id
  `;return e.prepare(r,{pluck:!0}).get(i)??null}function Zo(e){let[n,r]=t.Vn`
    SELECT * FROM pinnedMessages
    WHERE expiresAt IS NOT null
    ORDER BY expiresAt ASC
    LIMIT 1
  `;return e.prepare(n).get(r)??null}function Qo(e,n){let[r,i]=t.Vn`
    DELETE FROM pinnedMessages
    WHERE expiresAt <= ${n}
    RETURNING *
  `;return e.prepare(r).all(i)}t.Fn(),t.oa();function $o(e){return{...e,isFinished:+!!e.isFinished,primaryCtaDataJson:e.primaryCtaData==null?null:JSON.stringify(e.primaryCtaData),secondaryCtaDataJson:e.secondaryCtaData==null?null:JSON.stringify(e.secondaryCtaData)}}function es(e){return{...e,isFinished:e.isFinished===1,primaryCtaData:e.primaryCtaDataJson==null?null:JSON.parse(e.primaryCtaDataJson),secondaryCtaData:e.secondaryCtaDataJson==null?null:JSON.parse(e.secondaryCtaDataJson)}}function ts(e,n){let[r,i]=t.Vn`
    SELECT EXISTS (
      SELECT 1 FROM megaphones
      WHERE id = ${n}
    )
  `;return e.prepare(r,{pluck:!0}).get(i)===1}function ns(e){let[n,r]=t.Vn`
    SELECT * FROM megaphones
  `;return e.prepare(n).all(r).map(e=>es(e))}function rs(e){let[n,r]=t.Vn`
    SELECT id FROM megaphones
  `;return e.prepare(n,{pluck:!0}).all(r)}function is(e,n){let r=$o(n),[i,a]=t.Vn`
    INSERT INTO megaphones (
      id,
      desktopMinVersion,
      priority,
      dontShowBeforeEpochMs,
      dontShowAfterEpochMs,
      showForNumberOfDays,
      primaryCtaId,
      secondaryCtaId,
      primaryCtaDataJson,
      secondaryCtaDataJson,
      conditionalId,
      title,
      body,
      primaryCtaText,
      secondaryCtaText,
      imagePath,
      localeFetched,
      shownAt,
      snoozedAt,
      snoozeCount,
      isFinished
    ) VALUES (
      ${r.id},
      ${r.desktopMinVersion},
      ${r.priority},
      ${r.dontShowBeforeEpochMs},
      ${r.dontShowAfterEpochMs},
      ${r.showForNumberOfDays},
      ${r.primaryCtaId},
      ${r.secondaryCtaId},
      ${r.primaryCtaDataJson},
      ${r.secondaryCtaDataJson},
      ${r.conditionalId},
      ${r.title},
      ${r.body},
      ${r.primaryCtaText},
      ${r.secondaryCtaText},
      ${r.imagePath},
      ${r.localeFetched},
      ${r.shownAt},
      ${r.snoozedAt},
      ${r.snoozeCount},
      ${r.isFinished}
    )
  `;e.prepare(i).run(a)}function as(e,t){return e.transaction(()=>{is(e,t)})()}function os(e,n){let r=$o(n),[i,a]=t.Vn`
    UPDATE megaphones
    SET
      desktopMinVersion = ${r.desktopMinVersion},
      priority = ${r.priority},
      dontShowBeforeEpochMs = ${r.dontShowBeforeEpochMs},
      dontShowAfterEpochMs = ${r.dontShowAfterEpochMs},
      showForNumberOfDays = ${r.showForNumberOfDays},
      primaryCtaId = ${r.primaryCtaId},
      secondaryCtaId = ${r.secondaryCtaId},
      primaryCtaDataJson = ${r.primaryCtaDataJson},
      secondaryCtaDataJson = ${r.secondaryCtaDataJson},
      conditionalId = ${r.conditionalId},
      title = ${r.title},
      body = ${r.body},
      primaryCtaText = ${r.primaryCtaText},
      secondaryCtaText = ${r.secondaryCtaText},
      imagePath = ${r.imagePath},
      localeFetched = ${r.localeFetched},
      shownAt = ${r.shownAt},
      snoozedAt = ${r.snoozedAt},
      snoozeCount = ${r.snoozeCount},
      isFinished = ${r.isFinished}
    WHERE
      id = ${r.id}
  `;e.prepare(i).run(a)}function ss(e,n){let[r,i]=t.Vn`
    UPDATE megaphones
    SET isFinished = 1
    WHERE id = ${n}
  `,a=e.prepare(r).run(i);t.ca(a.changes===1,`finishMegaphone: Expected changes: 1, Actual: ${a.changes}`)}function cs(e,n){let[r,i]=t.Vn`
    UPDATE megaphones
    SET
      snoozedAt = ${Date.now()},
      snoozeCount = snoozeCount + 1
    WHERE id = ${n}
  `,a=e.prepare(r).run(i);t.ca(a.changes===1,`snoozeMegaphone: Expected changes: 1, Actual: ${a.changes}`)}function ls(e,n){let[r,i]=t.Vn`
    DELETE FROM megaphones
    WHERE id = ${n}
  `,a=e.prepare(r).run(i);t.ca(a.changes===1,`deleteMegaphone: Expected changes: 1, Actual: ${a.changes}`)}function us(e){let[n,r]=t.Vn`
    DELETE FROM megaphones
  `;return e.prepare(n).run(r).changes}function ds(e){let t=e.prepare(`SELECT imagePath FROM megaphones WHERE imagePath IS NOT NULL`,{pluck:!0}).all();return new Set(t)}t.Fn();function fs(e){let[n,r]=t.Vn`
    SELECT aci
    FROM key_transparency_account_data
  `;return e.prepare(n,{pluck:!0}).all(r)}function ps(e,n){let[r,i]=t.Vn`
    SELECT data
    FROM key_transparency_account_data
    WHERE aci IS ${n}
  `;return e.prepare(r,{pluck:!0}).get(i)}function ms(e,n,r){let[i,a]=t.Vn`
    INSERT OR REPLACE INTO key_transparency_account_data
      (aci, data)
    VALUES
      (${n}, ${r});
  `;e.prepare(i).run(a)}function hs(e){e.exec(`
    DELETE FROM key_transparency_account_data;
  `)}i.it(),t.Fn();function gs(e){return e?t.Un`NULL IS NULL`:t.Un`storyId IS NULL`}function _s(e){return t.Gn(e.map(({conversationId:e,lastRemindedAt:n,includeStoryReplies:r})=>t.Un`(${e}, ${n}, ${+!!r})`))}function vs(e){return t.Vn`
    WITH cutoffs(conversationId, lastRemindedAt, includeStoryReplies) AS (
      VALUES ${_s(e)}
    )
    SELECT
      messages.conversationId AS conversationId,
      MIN(messages.received_at_ms) AS oldestUnremindedReceivedAtMs,
      MAX(messages.received_at_ms) AS newestUnreadReceivedAtMs
    FROM messages
    INNER JOIN cutoffs ON cutoffs.conversationId IS messages.conversationId
    WHERE
      messages.readStatus = ${t.Hn(i.rt.Unread)} AND
      messages.isStory IS 0 AND
      (cutoffs.includeStoryReplies IS 1 OR messages.storyId IS NULL) AND
      messages.received_at_ms > IFNULL(cutoffs.lastRemindedAt, 0)
    GROUP BY messages.conversationId
  `}function ys(e,n){return t.Cn(e,n,(t,n)=>{let[r,i]=vs(t);return e.prepare(r,{persistent:n}).all(i)})}function bs(e,n,{includeStoryReplies:r,ourAci:a}){let o;return o=n===`mentions`?t.Un`mentionsMe IS 1`:n===`replies`?t.Un`json ->> '$.quote.authorAci' IS ${a}`:t.Un`TRUE`,t.Un`
    conversationId = ${e} AND
    readStatus = ${t.Hn(i.rt.Unread)} AND
    isStory IS 0 AND
    (${gs(r)}) AND
    (${o})
  `}function xs(e,n,r){return t.Vn`
    SELECT count(1) FROM messages
    WHERE ${bs(e,n,r)}
  `}function Ss(e,n,r){return t.Vn`
    SELECT
      sourceServiceId,
      MAX(received_at_ms) AS latestReceivedAtMs
    FROM messages
    WHERE
      sourceServiceId IS NOT NULL AND
      ${bs(e,n,r)}
    GROUP BY sourceServiceId
    ORDER BY latestReceivedAtMs DESC
    LIMIT ${5}
  `}function Cs(e,t,n){return e.transaction(()=>{let r=r=>{let[i,a]=xs(t,r,n);return e.prepare(i,{pluck:!0}).get(a)??0},i=r=>{let[i,a]=Ss(t,r,n);return e.prepare(i).all(a)},a=r(`all`),o=r(`mentions`),s=r(`replies`);return{unreadMessageCount:a,mentionCount:o,replyCount:s,senders:i(`all`),mentioners:o>0?i(`mentions`):[],repliers:s>0?i(`replies`):[]}})()}i.Nn(),i.P(),i.O(),t.oa();const ws=new class e{#e;constructor(e){this.#e=e}fatal(...e){this.#t(`fatal`,e)}error(...e){this.#t(`error`,e)}warn(...e){this.#t(`warn`,e)}info(...e){this.#t(`info`,e)}debug(...e){this.#t(`debug`,e)}trace(...e){this.#t(`trace`,e)}child(t){return new e(`${this.#e}[${t}] `)}#t(e,n){if(d.parentPort){let[t,...r]=n,i={type:`log`,level:e,args:[this.#e+t].concat(r)};d.parentPort.postMessage(i)}else t.ca(!1,`must be test environment`),g[e](this.#e+(0,u.format)(...n))}}(``);t.do(),t.R(),t.pn(),t.Sa();const F=t.Mo().optional().transform(t.I).catch(null),I=t.Oo().optional().transform(t.I).catch(null),Ts=t.ho(Uint8Array).optional().transform(t.I).catch(null),Es=t.No([t.To(1),t.To(2)]).optional().transform(t.I).catch(null),L=t.No([t.To(0),t.To(1)]).optional().transform(t.I).catch(null),Ds=t.ko({messageId:t.Mo(),messageType:t.Mo(),editHistoryIndex:t.Oo(),attachmentType:t.mn,orderInMessage:t.Oo(),conversationId:t.Mo(),sentAt:t.Oo().catch(0),receivedAt:t.Oo().catch(0),size:t.Oo().catch(0),contentType:t.Mo().catch(t.la),receivedAtMs:I,duration:I,path:F,clientUuid:F,localKey:F,plaintextHash:F,caption:F,blurHash:F,height:I,width:I,digest:F,key:F,fileName:F,downloadPath:F,transcodingTargetQuality:I,transitCdnKey:F,transitCdnNumber:I,transitCdnUploadTimestamp:I,backupCdnNumber:I,incrementalMac:F,incrementalMacChunkSize:I,thumbnailPath:F,thumbnailSize:I,thumbnailContentType:F,thumbnailLocalKey:F,thumbnailVersion:Es,screenshotPath:F,screenshotSize:I,screenshotContentType:F,screenshotLocalKey:F,screenshotVersion:Es,backupThumbnailPath:F,backupThumbnailSize:I,backupThumbnailContentType:F,backupThumbnailLocalKey:F,backupThumbnailVersion:Es,storyTextAttachmentJson:F,localBackupPath:F,audioWaveform:Ts,flags:I,error:L,wasTooBig:L,backfillError:L,isCorrupted:L,isViewOnce:L,copiedFromQuotedAttachment:L,version:Es,pending:L});i.l(),t.oo(),t.Fn();let R;(function(e){let n=null,r=0,i=!1,a=!1,o=null;function s(e){n=e}e.setOnCheckpointNeeded=s;function c(){n=null,o!=null&&(clearTimeout(o),o=null),r=0,i=!1,a=!1}e._reset=c;function l(e,n,r,i,a){try{e.pragma(`wal_checkpoint(TRUNCATE)`),a()}catch(o){if(o.code!==`SQLITE_LOCKED`){n.error(`WalCheckpoints.run: Unexpected error (attempts: ${r}, reason: ${i})`,t.co(o));return}n.warn(`WalCheckpoints.run: Database is locked, retrying (attempts: ${r}, reason: ${i})`,t.co(o)),setTimeout(()=>{l(e,n,r+1,i,a)},1e3)}}function u(e,t,n){o!=null&&(clearTimeout(o),o=null),l(e,t,0,n,()=>{r=Date.now(),i=!1,a=!1})}e.runImmediately=u;function d(e,t){if(n==null){e.error(`WalCheckpoints.runWhenIdle: setOnCheckpointNeeded has not been called`);return}i||(i=!0,n(t))}function f(e,t){if(i)return;let n=a,s=e===`delete`;e===`delete`&&(a=!0);let c=Date.now()-r,l=a?5e3:3e4;if(c>=l){o!=null&&(clearTimeout(o),o=null),d(t,e);return}if(o!=null){if(n||!s)return;clearTimeout(o)}o=setTimeout(()=>{o=null,d(t,e)},l-c)}e._scheduleRun=f;function p(e,t){e.setWalHook((e,n)=>{n>=1e3?d(t,`page-threshold`):f(`commit`,t)})}e.setupCommitHook=p;function m(e){let[n,r]=t.Vn`
      SELECT name FROM sqlite_master
      WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
        AND name NOT LIKE 'messages_fts_%'
        AND sql NOT LIKE 'CREATE VIRTUAL TABLE%'
    `;return e.prepare(n,{pluck:!0}).all(r)}function h(e,t){e.createFunction(`_wal_checkpoint_on_delete`,()=>{f(`delete`,t)});let n=m(e);for(let t of n)e.exec(`
        CREATE TEMP TRIGGER IF NOT EXISTS _wal_checkpoint_${t}_after_delete
        AFTER DELETE ON "${t}"
        BEGIN
          SELECT _wal_checkpoint_on_delete();
        END;
      `)}e.setupDeleteTriggers=h})(R||={}),i.o(),t.Fn(),t.R(),t.k();function Os(e){return{...e,packKey:e.packKey||null,deletedAtTimestampMs:e.deletedAtTimestampMs||null,favoritedAtTimestampMs:e.favoritedAtTimestampMs||null,storageID:e.storageID||null,storageVersion:e.storageVersion||null,storageNeedsSync:+!!e.storageNeedsSync,storageUnknownFields:e.storageUnknownFields||null}}function ks(e){return{...e,packKey:e.packKey||void 0,deletedAtTimestampMs:e.deletedAtTimestampMs||void 0,favoritedAtTimestampMs:e.favoritedAtTimestampMs||void 0,storageID:e.storageID||void 0,storageVersion:e.storageVersion||void 0,storageNeedsSync:!!e.storageNeedsSync,storageUnknownFields:e.storageUnknownFields||void 0}}function As(e){return{...e,isCoverOnly:!!e.isCoverOnly,emoji:e.emoji==null?void 0:t.O.unsafeCastMaybeInvalidStringToVariant(e.emoji),version:e.version||1,localKey:t.L(e.localKey),size:t.L(e.size)}}function js(e){let[n,r]=t.Vn`
    SELECT * FROM favorite_stickers
    ORDER BY favoritedAtTimestampMs DESC;
  `;return e.prepare(n).all(r).map(e=>ks(e))}function Ms(e){let[n,r]=t.Vn`
    SELECT * FROM favorite_stickers
    WHERE
      deletedAtTimestampMs IS NULL OR
      deletedAtTimestampMs IS 0
    ORDER BY favoritedAtTimestampMs DESC;
  `;return e.prepare(n).all(r).map(e=>ks(e))}function Ns(e){return(e.prepare(`
      SELECT
        stickers.*,
        favorite_stickers.favoritedAtTimestampMs
      FROM stickers
      JOIN favorite_stickers
        ON stickers.packId = favorite_stickers.packId AND
        stickers.id = favorite_stickers.stickerId
      WHERE
        deletedAtTimestampMs IS NULL OR
        deletedAtTimestampMs IS 0
      ORDER BY favorite_stickers.favoritedAtTimestampMs DESC
      `).all()||[]).map(e=>As(e))}function Ps(e,n){let[r,i]=t.Vn`
    SELECT * FROM favorite_stickers
    WHERE packId = ${n};
  `;return e.prepare(r).all(i).map(e=>ks(e))}function Fs(e,{packId:n,stickerId:r}){let[i,a]=t.Vn`
    SELECT * FROM favorite_stickers
    WHERE
      packId = ${n} AND
      stickerId = ${r};
  `,o=e.prepare(i).get(a);return o?ks(o):void 0}function Is(e,{packId:n,stickerId:r}){let[i,a]=t.Vn`
    SELECT * FROM stickers
    WHERE
      id = ${r} AND
      packId = ${n};
  `,o=e.prepare(i).get(a);return o?As(o):void 0}function Ls(e,t){return e.prepare(`
      SELECT key FROM sticker_packs
      WHERE id IS $packId
      `).get({packId:t})?.key}function Rs(e,t){let n=Os(t);e.prepare(`
      INSERT INTO favorite_stickers(
        packId,
        stickerId,
        packKey,
        favoritedAtTimestampMs,
        deletedAtTimestampMs,
        status,
        storageID,
        storageVersion,
        storageUnknownFields,
        storageNeedsSync
      ) VALUES (
        $packId,
        $stickerId,
        $packKey,
        $favoritedAtTimestampMs,
        $deletedAtTimestampMs,
        $status,
        $storageID,
        $storageVersion,
        $storageUnknownFields,
        $storageNeedsSync
      );
      `).run(n)}function zs(e,{packId:t,stickerId:n}){return e.transaction(()=>{let r=Fs(e,{packId:t,stickerId:n});if(r){let{deletedAtTimestampMs:e,favoritedAtTimestampMs:t}=r;if(!e&&t)return r}let i=r?.packKey??Ls(e,t);if(!i)return;let a=!!Is(e,{packId:t,stickerId:n}),o={packKey:i,favoritedAtTimestampMs:new Date().getTime(),deletedAtTimestampMs:void 0,status:a?`installed`:`known`,storageNeedsSync:!0},s;return r?(s={...r,...o},Bs(e,s)):(s={...o,packId:t,stickerId:n},Rs(e,s)),s})()}function Bs(e,t){let n=Os(t);e.prepare(`
    UPDATE favorite_stickers SET
      packKey = $packKey,
      favoritedAtTimestampMs = $favoritedAtTimestampMs,
      deletedAtTimestampMs = $deletedAtTimestampMs,
      status = $status,
      storageID = $storageID,
      storageVersion = $storageVersion,
      storageUnknownFields = $storageUnknownFields,
      storageNeedsSync = $storageNeedsSync
    WHERE
      packId = $packId AND
      stickerId = $stickerId;
    `).run(n)}function Vs(e,{packId:t,stickerId:n},r){e.prepare(`
    UPDATE favorite_stickers SET
      status = $status
    WHERE
      packId = $packId AND
      stickerId = $stickerId;
    `).run({packId:t,stickerId:n,status:r})}function Hs(e,{packId:n,stickerId:r}){let i=Fs(e,{packId:n,stickerId:r});if(i&&i.deletedAtTimestampMs){let{deletedAtTimestampMs:e,storageNeedsSync:t}=i;return{deletedAtTimestampMs:e,storageNeedsSync:t}}let[a,o]=t.Vn`
      UPDATE favorite_stickers
      SET
        deletedAtTimestampMs = ${new Date().getTime()},
        storageNeedsSync = 1
      WHERE
        packId = ${n} AND
        stickerId = ${r} AND
        deletedAtTimestampMs IS NULL
      RETURNING deletedAtTimestampMs`,s=e.prepare(a).get(o);if(s)return{deletedAtTimestampMs:s.deletedAtTimestampMs,storageNeedsSync:!0}}function Us(e,{packId:n,stickerId:r}){let[i,a]=t.Vn`
    DELETE FROM favorite_stickers
    WHERE
      packId = ${n} AND
      stickerId = ${r};
  `;e.prepare(i).run(a)}function Ws(e,{packId:t,stickerId:n}){if(!t)throw Error(`deleteSticker: Provided data did not have a truthy packId`);return e.transaction(()=>{let r=e.prepare(`
          SELECT status FROM sticker_packs
          WHERE id = $packId;
          `).get({packId:t});if(!r)return;let{status:i}=r;if(!(i===`installed`||i===`downloaded`))return e.prepare(`
        DELETE FROM stickers
        WHERE
          packId = $packId AND
          id = $stickerId
        RETURNING path;
        `,{pluck:!0}).get({packId:t,stickerId:n})})()}t.do(),i.it(),i.ni(),t.oo(),t.oa(),n.f(),t.R(),t.Ba(),t.Fn(),t.P(),i.T(),t.pn(),i.kt(),t.ja(),t.xn(),i.tt();const{fromPairs:Gs,groupBy:Ks,isBoolean:qs,isNil:Js,isNumber:z,isString:Ys,last:Xs,map:Zs,mapValues:Qs,noop:$s,omit:B,partition:ec,pick:tc}=h.default,nc=[`messageId`,`attachmentType`,`attachmentSignature`,`receivedAt`,`sentAt`,`contentType`,`size`,`active`,`attempts`,`retryAfter`,`lastAttemptTimestamp`,`attachmentJson`,`ciphertextSize`,`originalSource`,`source`],rc={close:mc,getIdentityKeyById:bc,getAllIdentityKeys:wc,getKyberPreKeyById:Ec,getAllKyberPreKeys:Mc,getPreKeyById:Pc,getAllPreKeys:zc,getSignedPreKeyById:Hc,getAllSignedPreKeys:qc,getItemById:Xc,getAllItems:Zc,getSenderKeyById:tl,getAllSenderKeys:rl,getAllSentProtos:fl,_getAllSentProtoRecipients:pl,_getAllSentProtoMessageIds:ml,getAllSessions:Cl,getAllKyberTriples:wl,getConversationCount:Tl,getConversationById:Nl,getAllConversations:Pl,getAllConversationIds:Fl,getGroupSendCombinedEndorsementExpiration:ao,getGroupSendEndorsementsData:oo,getGroupSendMemberEndorsement:so,searchMessages:Il,getMessageCount:Rl,getStoryCount:Ll,getRecentStoryReplies:Ou,countStoryReadsByConversation:pp,getReactionByTimestamp:Cu,_getAllReactions:Eu,getMessageByAuthorAciAndSentAt:gu,getMessageById:du,getMessagesById:fu,_getAllMessages:pu,_getAllEditedMessages:Xp,getAllMessageIds:hu,getMessagesBySentAt:Fd,getExpiredMessages:Id,getMessagesUnexpectedlyMissingExpirationStartTimestamp:Ld,getSoonestMessageExpiry:Rd,getNextTapToViewMessageTimestampToAgeOut:zd,getTapToViewMessagesNeedingErase:Bd,getOlderMessagesByConversation:Au,getAllStories:ju,getNewerMessagesByConversation:Mu,getOldestUnreadMentionOfMeForConversation:Hu,getTotalUnreadForConversation:Uu,getTotalUnreadMentionsOfMeForConversation:Wu,getUnremindedUnreadMessageTimeRanges:ys,getUnreadReminderSummaryData:Cs,getMessageMetricsForConversation:Ku,getConversationRangeCenteredOnMessage:qu,getConversationMessageStats:zu,getLastConversationMessage:Bu,getAllCallHistory:Ju,getCallHistoryUnreadCallConversationIds:ld,getCallHistoryUnreadCountsByConversationId:ud,getCallHistoryMessageByCallId:$u,getCallHistory:ed,getCallHistoryGroupsCount:yd,getCallHistoryGroups:Sd,hasGroupCallHistoryMessage:wd,getPrevUnreadCallIdInConversation:Td,hasMedia:Ed,getSortedMedia:Od,getSortedNonAttachmentMedia:kd,getSortedDocuments:Ad,getAllNotificationProfiles:gp,getNotificationProfileById:_p,getAllDonationReceipts:Ya,getDonationReceiptById:Xa,getAllChatFolders:uo,getCurrentChatFolders:fo,getChatFolder:po,hasAllChatsChatFolder:go,getOldestDeletedChatFolder:Eo,getAllCustomChatColors:Mo,getAccount:zo,getAllMegaphones:ns,getAllMegaphoneIds:rs,hasMegaphone:ts,getAllKTAcis:fs,getKTAccountData:ps,getAllPinnedMessages:Uo,getPinnedMessagesPreloadDataForConversation:Wo,getNextExpiringPinnedMessageAcrossConversations:Zo,callLinkExists:xa,getAllCallLinks:wa,getCallLinkByRoomId:Sa,getCallLinkRecordByRoomId:Ca,getDefunctCallLinkByRoomId:Ba,getAllAdminCallLinks:La,getAllCallLinkRecordsForStorageService:Ia,getAllDefunctCallLinksForStorageService:za,getTimestampOfOldestDefunctCallLink:Ua,getTimestampOfOldestDeletedCallLink:Ka,getMessagesBetween:Fu,getNearbyMessageFromDeletedSet:Iu,getMostRecentAddressableMessages:Bl,getMostRecentAddressableNondisappearingMessages:Vl,getUnprocessedCount:Hd,_getAttachmentDownloadJob:Jd,getStickerCount:Of,getAllStickerPacks:kf,getInstalledStickerPacks:Pf,getUninstalledStickerPacks:Nf,getSticker:Is,getStickerPackInfo:Ff,getAllStickers:Rf,getAllFavoriteStickers:js,getAllFavoriteStickersForBackup:Ms,getFavoriteStickersFromPack:Ps,getAllInstalledFavoriteStickers:Ns,getFavoriteSticker:Fs,getRecentStickers:zf,getRecentEmojis:Vf,getRecentGifs:Uf,getAllBadges:Kf,getAllBadgeImageFileLocalPaths:Yf,getAllMegaphoneImageLocalPaths:ds,getAllStoryDistributionsWithMembers:rp,getStoryDistributionWithMembers:ip,_getAllStoryDistributions:$f,_getAllStoryDistributionMembers:ep,_getAllStoryReads:lp,getLastStoryReadsForAuthor:fp,getMessagesNeedingUpgrade:Ep,getMessageServerGuidsForSpam:Op,getJobsInQueue:Rp,wasGroupCallRingPreviouslyCanceled:Bp,getMaxMessageCounter:Wp,getStatisticsForLogging:Gp,getMostRecentAttachmentUploadData:ru,getBackupCdnObjectMetadata:pf,getBackupAttachmentDownloadProgress:Zd,getAttachmentReferencesForMessages:ma,getMessageCountBySchemaVersion:Qp,getMessageSampleForSchemaVersion:$p,isAttachmentSafeToDelete:nu,getAllProtectedAttachmentPaths:tu,getKnownMessageAttachments:kp,finishGetKnownMessageAttachments:Ap,pageMessages:jp,finishPageMessages:Mp,pageBackupMessages:Np,getKnownDownloads:Pp,getKnownConversationAttachments:Fp,__dangerouslyRunAbitraryReadOnlySqlQuery:cm},ic={close:hc,removeIndexedDBFiles:_c,createOrUpdateIdentityKey:yc,bulkAddIdentityKeys:xc,removeIdentityKeyById:Sc,removeAllIdentityKeys:Cc,createOrUpdateKyberPreKey:Tc,bulkAddKyberPreKeys:Dc,removeKyberPreKeyById:Oc,removeKyberPreKeysByServiceId:kc,removeAllKyberPreKeys:jc,createOrUpdatePreKey:Nc,bulkAddPreKeys:Fc,removePreKeyById:Ic,removePreKeysByServiceId:Lc,removeAllPreKeys:Rc,createOrUpdateSignedPreKey:Vc,bulkAddSignedPreKeys:Uc,removeSignedPreKeyById:Wc,removeSignedPreKeysByServiceId:Gc,removeAllSignedPreKeys:Kc,createOrUpdateItem:Yc,removeItemById:Qc,removeAllItems:$c,createOrUpdateSenderKey:el,removeAllSenderKeys:nl,removeSenderKeyById:il,insertSentProto:al,deleteSentProtosOlderThan:ol,deleteSentProtoByMessageId:sl,insertProtoRecipients:cl,deleteSentProtoRecipient:ll,removeAllSentProtos:dl,getSentProtoByRecipient:ul,createOrUpdateSession:gl,createOrUpdateSessions:_l,commitDecryptResult:vl,removeSessionById:yl,removeSessionsByConversation:bl,removeSessionsByServiceId:xl,removeAllSessions:Sl,saveConversation:Dl,saveConversations:Ol,updateConversation:kl,updateConversations:Al,_removeConversation:jl,_removeAllConversations:Ml,removeAllConversationColors:Kp,removeAllProfileKeyCredentials:qp,getUnreadByConversationAndMarkRead:vu,getUnreadEditedMessagesAndMarkRead:Zp,getUnreadReactionsAndMarkRead:yu,getUnreadPollVotesAndMarkRead:xu,replaceAllEndorsementsForGroup:eo,deleteAllEndorsementsForGroup:io,saveMessage:au,saveMessages:ou,saveMessagesIndividually:su,removeMessage:cu,removeMessages:uu,markReactionAsRead:bu,markPollVoteAsRead:Su,addReaction:wu,removeReactionFromConversation:Tu,_removeAllReactions:Du,_removeAllMessages:mu,_removeMessage:cu,clearCallHistory:Xu,_removeAllCallHistory:Yu,markCallHistoryDeleted:Zu,cleanupCallHistoryMessages:Qu,getUnreadCallMessageAndMarkRead:md,getUnreadCallMessagesAndMarkRead:hd,getUnreadCallMessagesInConversationAndMarkRead:gd,saveCallHistory:Cd,markCallHistoryMissed:Md,insertCallLink:Ea,insertOrUpdateCallLinkFromSync:Da,updateCallLink:Oa,updateCallLinkState:ka,markAllCallLinksDeleted:Fa,markCallLinkDeleted:Na,deleteCallLink:qa,deleteDefunctCallLink:Wa,deleteCallHistoryByRoomId:Ma,deleteCallLinkAndHistory:Pa,_removeAllCallLinks:Ra,insertDefunctCallLink:Va,updateDefunctCallLink:Ha,deleteExpiredCallLinks:Ja,deleteExpiredDefunctCallLinks:Ga,migrateConversationMessages:Pd,saveEditedMessage:Yp,saveEditedMessages:Jp,incrementMessagesMigrationAttempts:Dp,removeSyncTaskById:Hl,removeSyncTasks:Wl,saveSyncTasks:Gl,incrementAllSyncTaskAttempts:ql,dequeueOldestSyncTasks:Jl,getUnprocessedByIdsAndIncrementAttempts:Wd,getAllUnprocessedIds:Ud,removeUnprocessed:Kd,removeAllUnprocessed:qd,getNextAttachmentDownloadJobs:Qd,saveAttachmentDownloadJob:ef,saveAttachmentDownloadJobs:$d,resetAttachmentDownloadActive:tf,resetBackupAttachmentDownloadJobsRetryAfter:nf,removeAttachmentDownloadJob:rf,removeAttachmentDownloadJobsForMessage:af,removeAllBackupAttachmentDownloadJobs:Yd,resetBackupAttachmentDownloadStats:Xd,getAndProtectExistingAttachmentPath:Zl,releaseAttachmentPathProtections:$l,protectAttachmentPathFromDeletion:Ql,resetProtectedAttachmentPaths:eu,getNextAttachmentBackupJobs:lf,saveAttachmentBackupJob:cf,markAllAttachmentBackupJobsInactive:sf,removeAttachmentBackupJob:uf,clearAllAttachmentBackupJobs:of,clearAllBackupCdnObjectMetadata:df,saveBackupCdnObjectMetadata:ff,createOrUpdateStickerPack:mf,createOrUpdateStickerPacks:hf,updateStickerPackStatusAndPosition:gf,updateStickerPackInfo:_f,updateStickerPacksPositions:vf,createOrUpdateSticker:xf,createOrUpdateStickers:Sf,updateStickerLastUsed:Cf,addStickerPackReference:wf,deleteStickerPackReference:Tf,deleteStickerPack:Df,getUnresolvedStickerPackReferences:Ef,addUninstalledStickerPack:Af,addUninstalledStickerPacks:jf,installStickerPack:If,uninstallStickerPack:Lf,removeUninstalledStickerPack:Mf,clearAllErrorStickerPackAttempts:yf,clearStickerPackAttempts:bf,createFavoriteSticker:Rs,addFavoriteStickerFromStickerRef:zs,updateFavoriteSticker:Bs,updateFavoriteStickerStatus:Vs,markFavoriteStickerDeleted:Hs,deleteFavoriteSticker:Us,maybeDeleteSticker:Ws,updateEmojiUsage:Bf,addRecentGif:Wf,removeRecentGif:Gf,updateOrCreateBadges:qf,badgeImageFileDownloaded:Jf,getRecentStaleRingsAndMarkOlderMissed:Nd,_deleteAllStoryDistributions:tp,createNewStoryDistribution:np,modifyStoryDistribution:ap,modifyStoryDistributionMembers:op,modifyStoryDistributionWithMembers:sp,deleteStoryDistribution:cp,_deleteAllStoryReads:up,addNewStoryRead:dp,_deleteAllNotificationProfiles:vp,createNotificationProfile:xp,deleteNotificationProfileById:yp,markNotificationProfileDeleted:bp,updateNotificationProfile:Sp,_deleteAllDonationReceipts:Za,deleteDonationReceiptById:Qa,createDonationReceipt:$a,createChatFolder:ho,createAllChatsChatFolder:_o,upsertAllChatsChatFolderFromSync:vo,updateChatFolder:yo,updateChatFolderToggleChat:bo,updateChatFolderPositions:wo,updateChatFolderDeletedAtTimestampMsFromSync:To,markChatFolderDeleted:So,deleteExpiredChatFolders:Do,deleteChatFolderById:Oo,createCustomChatColor:No,createCustomChatColors:Po,updateCustomChatColor:Fo,deleteCustomChatColor:Io,updateAccountDefaultBubbleColor:Bo,createMegaphone:as,updateMegaphone:os,deleteMegaphone:ls,finishMegaphone:ss,snoozeMegaphone:cs,internalDeleteAllMegaphones:us,setKTAccountData:ms,removeAllKTAccountData:hs,appendPinnedMessage:Yo,deletePinnedMessageByMessageId:Xo,deleteAllExpiredPinnedMessagesBefore:Qo,removeAll:Cp,removeAllConfiguration:wp,eraseStorageServiceState:Tp,insertJob:X,deleteJob:zp,processGroupCallRingCancellation:Vp,cleanExpiredGroupCallRingCancellations:Up,disableMessageInsertTriggers:em,enableMessageInsertTriggersAndBackfill:im,ensureMessageInsertTriggersAreEnabled:sm,disableFSync:nm,enableFSyncAndCheckpoint:rm,_testOnlyRemoveMessageAttachments:iu,removeKnownStickers:Ip,removeKnownDraftAttachments:Lp,runCorruptionChecks:Xf};function ac(e){let{expireTimerVersion:n}=e,r=JSON.parse(e.json),a=e.bubbleColorPreset!=null&&i.nt(e.bubbleColorPreset)?e.bubbleColorPreset:void 0,o=e.customChatColorId==null?void 0:e.customChatColorId,s;return i.Cr(e.profileLastFetchedAt)?s=e.profileLastFetchedAt:(t.aa(Js(e.profileLastFetchedAt),`profileLastFetchedAt contained invalid data; defaulting to undefined`),s=void 0),{...r,expireTimerVersion:n,profileLastFetchedAt:s,bubbleColorPreset:a,customChatColorId:o}}function oc(e,t){e.pragma(`key = "x'${t}'"`)}function sc(e){e.pragma(`journal_mode = WAL`),e.pragma(`synchronous = FULL`),R.setupCommitHook(e,V)}function cc(e){if(t.Pn(e)>0)return;let n=t.Nn(e),r=n>18?16:n;V.info(`migrateSchemaVersion: Migrating from schema_version ${n} to user_version ${r}`),t.Bn(e,r)}function lc(e,t){let n;try{return n=new m.default(e,{cacheStatements:!0}),oc(n,t),sc(n),cc(n),n}catch{n&&n.close(),V.info(`migrateDatabase: Migration without cipher change failed`)}n=new m.default(e);try{oc(n,t),n.pragma(`cipher_compatibility = 3`),cc(n),n.close(),n=new m.default(e),oc(n,t),n.pragma(`cipher_migrate`),sc(n)}catch(e){try{n.close()}catch{}throw e}return n}const uc=/[^0-9A-Fa-f]/;function dc(e,{key:n}){if(uc.exec(n))throw Error(`setupSQLCipher: key '${n}' is not valid`);let r=lc(e,n);try{r.pragma(`foreign_keys = ON`)}catch(e){try{r.close()}catch{}throw e}try{r.pragma(`fullfsync = false`),r.pragma(`checkpoint_fullfsync = true`)}catch(e){V.warn(`openAndSetUpSQLCipher: Unable to set fullfsync`,t.co(e))}return r.initTokenizer(),r}let V=ws,H,fc;(0,m.setLogger)((e,t)=>{if(e!==`SQLITE_SCHEMA`){if(e===`SQLITE_NOTICE`){V.info(`sqlite(${e}): ${t}`);return}V.warn(`sqlite(${e}): ${t}`)}});function pc({configDir:e,key:t,isPrimary:n}){if(!Ys(e))throw Error(`initialize: configDir is required!`);if(!Ys(t))throw Error(`initialize: key is required!`);fc=(0,a.join)(e,`IndexedDB`);let r=(0,a.join)(e,`sql`);(0,s.mkdirSync)(r,{recursive:!0}),H=(0,a.join)(r,`db.sqlite`);let i;try{return i=dc(H,{key:t}),n&&(la(i,V,{userDataPath:e}),R.setupDeleteTriggers(i,V)),Rl(i),i}catch(e){throw V.error(`Database startup error:`,e.stack),i?.close(),e}}function mc(e){e.close()}function hc(e){R.runImmediately(e,V,`close`),e.pragma(`optimize`),e.close()}function gc(){if(!H)throw Error(`removeDB: Cannot erase database without a databaseFilePath!`);V.warn(`removeDB: Removing all database files`),(0,s.rmSync)(H,{recursive:!0,force:!0}),(0,s.rmSync)(`${H}-shm`,{recursive:!0,force:!0}),(0,s.rmSync)(`${H}-wal`,{recursive:!0,force:!0})}function _c(e){if(!fc)throw Error(`removeIndexedDBFiles: Need to initialize and set indexedDBPath first!`);(0,s.rmSync)((0,a.join)(fc,`*.leveldb`),{recursive:!0,force:!0}),fc=void 0}function vc(e,t){return e}const U=`identityKeys`;function yc(e,n){return t.Dn(e,U,n)}function bc(e,n){return t.kn(e,U,n)}function xc(e,n){return t.wn(e,U,n)}function Sc(e,n){return t.zn(e,U,n)}function Cc(e){return t.Rn(e,U)}function wc(e){return t.On(e,U)}const W=`kyberPreKeys`;function Tc(e,n){return t.Dn(e,W,n)}function Ec(e,n){return t.kn(e,W,n)}function Dc(e,n){return t.wn(e,W,n)}function Oc(e,n){return t.zn(e,W,n)}function kc(e,t){e.prepare(`DELETE FROM kyberPreKeys WHERE ourServiceId IS $serviceId;`).run({serviceId:t})}function Ac(e,{id:n,signedPreKeyId:r,baseKey:i}){let[a,o]=t.Vn`
    INSERT OR FAIL INTO kyberPreKey_triples
      (id, signedPreKeyId, baseKey)
    VALUES
      (${n}, ${r}, ${i});
  `;try{e.prepare(a).run(o)}catch(e){throw e.code===`SQLITE_CONSTRAINT_UNIQUE`?Error(`Duplicate kyber triple ${n}:${r}`):e}}function jc(e){return t.Rn(e,W)}function Mc(e){return t.On(e,W)}const G=`preKeys`;function Nc(e,n){return t.Dn(e,G,n)}function Pc(e,n){return t.kn(e,G,n)}function Fc(e,n){return t.wn(e,G,n)}function Ic(e,n){return t.zn(e,G,n)}function Lc(e,t){e.prepare(`DELETE FROM preKeys WHERE ourServiceId IS $serviceId;`).run({serviceId:t})}function Rc(e){return t.Rn(e,G)}function zc(e){return t.On(e,G)}const Bc=`signedPreKeys`;function Vc(e,n){return t.Dn(e,Bc,n)}function Hc(e,n){return t.kn(e,Bc,n)}function Uc(e,n){return t.wn(e,Bc,n)}function Wc(e,n){return t.zn(e,Bc,n)}function Gc(e,t){e.prepare(`DELETE FROM signedPreKeys WHERE ourServiceId IS $serviceId;`).run({serviceId:t})}function Kc(e){return t.Rn(e,Bc)}function qc(e){return e.prepare(`
      SELECT json
      FROM signedPreKeys
      ORDER BY id ASC;
      `).all().map(e=>t.In(e.json))}const Jc=`items`;function Yc(e,n){return t.Dn(e,Jc,n)}function Xc(e,n){return t.kn(e,Jc,n)}function Zc(e){let n=e.prepare(`SELECT json FROM items ORDER BY id ASC;`).all().map(e=>t.In(e.json)),r=Object.create(null);for(let{id:e,value:t}of n)r[e]=t;return r}function Qc(e,n){return t.zn(e,Jc,n)}function $c(e){return t.Rn(e,Jc)}function el(e,t){e.prepare(`
    INSERT OR REPLACE INTO senderKeys (
      id,
      senderId,
      distributionId,
      data,
      lastUpdatedDate
    ) values (
      $id,
      $senderId,
      $distributionId,
      $data,
      $lastUpdatedDate
    )
    `).run(t)}function tl(e,t){return e.prepare(`SELECT * FROM senderKeys WHERE id = $id`).get({id:t})}function nl(e){e.prepare(`DELETE FROM senderKeys`).run()}function rl(e){return e.prepare(`SELECT * FROM senderKeys`).all()}function il(e,t){e.prepare(`DELETE FROM senderKeys WHERE id = $id`).run({id:t})}function al(e,n,r){let{recipients:a,messageIds:o}=r;return e.transaction(()=>{let r=t.H(e.prepare(`
      INSERT INTO sendLogPayloads (
        contentHint,
        proto,
        timestamp,
        urgent,
        hasPniSignatureMessage
      ) VALUES (
        $contentHint,
        $proto,
        $timestamp,
        $urgent,
        $hasPniSignatureMessage
      );
      `).run({...n,urgent:+!!n.urgent,hasPniSignatureMessage:+!!n.hasPniSignatureMessage}).lastInsertRowid,`insertSentProto/lastInsertRowid`),s=e.prepare(`
      INSERT INTO sendLogRecipients (
        payloadId,
        recipientServiceId,
        deviceId
      ) VALUES (
        $id,
        $recipientServiceId,
        $deviceId
      );
      `);for(let[e,n]of Object.entries(a)){t.ca(i.ii(e),`Recipient must be a service id`);for(let t of n)s.run({id:r,recipientServiceId:e,deviceId:t})}let c=e.prepare(`
      INSERT INTO sendLogMessageIds (
        payloadId,
        messageId
      ) VALUES (
        $id,
        $messageId
      );
      `);for(let e of new Set(o))c.run({id:r,messageId:e});return r})()}function ol(e,t){e.prepare(`
    DELETE FROM sendLogPayloads
    WHERE
      timestamp IS NULL OR
      timestamp < $timestamp;
    `).run({timestamp:t})}function sl(e,t){e.prepare(`
    DELETE FROM sendLogPayloads WHERE id IN (
      SELECT payloadId FROM sendLogMessageIds
      WHERE messageId = $messageId
    );
    `).run({messageId:t})}function cl(e,{id:t,recipientServiceId:n,deviceIds:r}){e.transaction(()=>{let i=e.prepare(`
      INSERT INTO sendLogRecipients (
        payloadId,
        recipientServiceId,
        deviceId
      ) VALUES (
        $id,
        $recipientServiceId,
        $deviceId
      );
      `);for(let e of r)i.run({id:t,recipientServiceId:n,deviceId:e})})()}function ll(e,n){let r=Array.isArray(n)?n:[n];return e.transaction(()=>{let n=[];for(let i of r){let{timestamp:r,recipientServiceId:a,deviceId:o}=i,[s,...c]=e.prepare(`
        SELECT sendLogPayloads.id, sendLogPayloads.hasPniSignatureMessage
        FROM sendLogPayloads
        INNER JOIN sendLogRecipients
          ON sendLogRecipients.payloadId = sendLogPayloads.id
        WHERE
          sendLogPayloads.timestamp = $timestamp AND
          sendLogRecipients.recipientServiceId = $recipientServiceId AND
          sendLogRecipients.deviceId = $deviceId;
       `).all({timestamp:r,recipientServiceId:a,deviceId:o});if(s==null)continue;c.length>0&&V.warn(`deleteSentProtoRecipient: More than one payload matches recipient and timestamp ${r}. Using the first.`);let{id:l,hasPniSignatureMessage:u}=s;e.prepare(`
        DELETE FROM sendLogRecipients
        WHERE
          payloadId = $id AND
          recipientServiceId = $recipientServiceId AND
          deviceId = $deviceId;
        `).run({id:l,recipientServiceId:a,deviceId:o});let d=e.prepare(`
        SELECT count(1) FROM sendLogRecipients
        WHERE payloadId = $id AND recipientServiceId = $recipientServiceId;
        `,{pluck:!0}).get({id:l,recipientServiceId:a})??0;d===0&&u&&(V.info(`deleteSentProtoRecipient: Successfully shared phone number with ${a} through message ${r}`),n.push(a)),t.ca(z(d),`deleteSentProtoRecipient: select count() returned non-number!`);let f=e.prepare(`SELECT count(1) FROM sendLogRecipients WHERE payloadId = $id;`,{pluck:!0}).get({id:l});t.ca(z(f),`deleteSentProtoRecipient: select count() returned non-number!`),!(f>0)&&(V.info(`deleteSentProtoRecipient: Deleting proto payload for timestamp ${r}`),e.prepare(`DELETE FROM sendLogPayloads WHERE id = $id;`).run({id:l}))}return{successfulPhoneNumberShares:n}})()}function ul(e,{now:t,recipientServiceId:n,timestamp:r}){ol(e,t-1e3*60*60*24);let i=e.prepare(`
    SELECT
      sendLogPayloads.*,
      GROUP_CONCAT(DISTINCT sendLogMessageIds.messageId) AS messageIds
    FROM sendLogPayloads
    INNER JOIN sendLogRecipients ON sendLogRecipients.payloadId = sendLogPayloads.id
    LEFT JOIN sendLogMessageIds ON sendLogMessageIds.payloadId = sendLogPayloads.id
    WHERE
      sendLogPayloads.timestamp = $timestamp AND
      sendLogRecipients.recipientServiceId = $recipientServiceId
    GROUP BY sendLogPayloads.id;
    `).get({timestamp:r,recipientServiceId:n});if(!i)return;let{messageIds:a}=i;return{...i,urgent:z(i.urgent)?!!i.urgent:!0,hasPniSignatureMessage:z(i.hasPniSignatureMessage)?!!i.hasPniSignatureMessage:!0,messageIds:a?a.split(`,`):[]}}function dl(e){e.prepare(`DELETE FROM sendLogPayloads;`).run()}function fl(e){return e.prepare(`SELECT * FROM sendLogPayloads;`).all().map(e=>({...e,urgent:z(e.urgent)?!!e.urgent:!0,hasPniSignatureMessage:z(e.hasPniSignatureMessage)?!!e.hasPniSignatureMessage:!0}))}function pl(e){return e.prepare(`SELECT * FROM sendLogRecipients;`).all()}function ml(e){return e.prepare(`SELECT * FROM sendLogMessageIds;`).all()}const hl=`sessions`;function gl(e,t){let{id:n,conversationId:r,ourServiceId:i,serviceId:a,deviceId:o,record:s}=t;if(!n)throw Error(`createOrUpdateSession: Provided data did not have a truthy id`);if(!r)throw Error(`createOrUpdateSession: Provided data did not have a truthy conversationId`);e.prepare(`
    INSERT OR REPLACE INTO sessions (
      id,
      conversationId,
      ourServiceId,
      serviceId,
      deviceId,
      record
    ) values (
      $id,
      $conversationId,
      $ourServiceId,
      $serviceId,
      $deviceId,
      $record
    )
    `).run({id:n,conversationId:r,ourServiceId:i,serviceId:a,deviceId:o,record:s})}function _l(e,t){e.transaction(()=>{for(let n of t)gl(e,n)})()}function vl(e,{kyberPreKeysToRemove:t,preKeysToRemove:n,senderKeys:r,sessions:i,unprocessed:a,kyberTriples:o}){e.transaction(()=>{if(t.length>0){let n=Oc(e,t);n===t.length?V.info(`commitDecryptResult: Removed ${n} kyberPreKeys`):V.error(`commitDecryptResult: Changed ${n} keys, but had ${t.length} kyberPreKeys to remove`)}if(n.length>0){let t=Ic(e,n);t===n.length?V.info(`commitDecryptResult: Removed ${t} preKeys`):V.error(`commitDecryptResult: Changed ${t} keys, but had ${n.length} preKeys to remove`)}for(let t of r)el(e,t);for(let t of i)gl(e,t);for(let t of a)Vd(e,t);for(let t of o)Ac(e,t)})()}function yl(e,n){return t.zn(e,hl,n)}function bl(e,t){e.prepare(`
    DELETE FROM sessions
    WHERE conversationId = $conversationId;
    `).run({conversationId:t})}function xl(e,t){e.prepare(`
    DELETE FROM sessions
    WHERE serviceId = $serviceId;
    `).run({serviceId:t})}function Sl(e){return t.Rn(e,hl)}function Cl(e){return e.prepare(`SELECT * FROM sessions`).all()}function wl(e){return e.prepare(`SELECT * FROM kyberPreKey_triples`).all()}function Tl(e){return t.An(e,`conversations`)}function El({members:e,membersV2:t}){return t?t.map(e=>e.aci).join(` `):e?e.join(` `):null}function Dl(e,n){let{active_at:r,e164:a,groupId:o,id:s,name:c,profileFamilyName:l,profileName:u,profileLastFetchedAt:d,type:f,serviceId:p,expireTimerVersion:m,bubbleColorPreset:h}=n,g=El(n),_=Lo(e,n.customChatColorId,`saveConversation(${s})`);e.prepare(`
    INSERT INTO conversations (
      id,
      json,

      e164,
      serviceId,
      groupId,

      active_at,
      type,
      members,
      name,
      profileName,
      profileFamilyName,
      profileFullName,
      profileLastFetchedAt,
      expireTimerVersion,
      bubbleColorPreset,
      customChatColorId
    ) values (
      $id,
      $json,

      $e164,
      $serviceId,
      $groupId,

      $active_at,
      $type,
      $members,
      $name,
      $profileName,
      $profileFamilyName,
      $profileFullName,
      $profileLastFetchedAt,
      $expireTimerVersion,
      $bubbleColorPreset,
      $customChatColorId
    );
    `).run({id:s,json:t.Ln(B(n,[`profileLastFetchedAt`,`expireTimerVersion`,`bubbleColorPreset`,`customChatColorId`])),e164:a||null,serviceId:p||null,groupId:o||null,active_at:r||null,type:f,members:g,name:c||null,profileName:u||null,profileFamilyName:l||null,profileFullName:i.on(u,l)||null,profileLastFetchedAt:d||null,expireTimerVersion:m,bubbleColorPreset:h??null,customChatColorId:_})}function Ol(e,t){e.transaction(()=>{for(let n of t)Dl(e,n)})()}function kl(e,n){let{id:r,active_at:a,type:o,name:s,profileName:c,profileFamilyName:l,profileLastFetchedAt:u,e164:d,serviceId:f,groupId:p,expireTimerVersion:m,bubbleColorPreset:h}=n,g=El(n),_=Lo(e,n.customChatColorId,`updateConversation(${r})`);e.prepare(`
    UPDATE conversations SET
      json = $json,

      e164 = $e164,
      serviceId = $serviceId,
      groupId = $groupId,

      active_at = $active_at,
      type = $type,
      members = $members,
      name = $name,
      profileName = $profileName,
      profileFamilyName = $profileFamilyName,
      profileFullName = $profileFullName,
      profileLastFetchedAt = $profileLastFetchedAt,
      expireTimerVersion = $expireTimerVersion,
      bubbleColorPreset = $bubbleColorPreset,
      customChatColorId = $customChatColorId
    WHERE id = $id;
    `).run({id:r,json:t.Ln(B(n,[`profileLastFetchedAt`,`bubbleColorPreset`,`customChatColorId`])),e164:d||null,serviceId:f||null,groupId:p||null,active_at:a||null,type:o,members:g,name:s||null,profileName:c||null,profileFamilyName:l||null,profileFullName:i.on(c,l)||null,profileLastFetchedAt:u||null,expireTimerVersion:m,bubbleColorPreset:h??null,customChatColorId:_})}function Al(e,t){e.transaction(()=>{for(let n of t)kl(e,n)})()}function jl(e,t){e.prepare(`DELETE FROM conversations WHERE id = $id;`).run({id:t})}function Ml(e){e.prepare(`DELETE from conversations;`).run()}function Nl(e,t){let n=e.prepare(`
      SELECT
        json,
        profileLastFetchedAt,
        expireTimerVersion,
        bubbleColorPreset,
        customChatColorId
      FROM conversations
      WHERE id = $id
      `).get({id:t});if(n)return ac(n)}function Pl(e){return e.prepare(`
      SELECT
        json,
        profileLastFetchedAt,
        expireTimerVersion,
        bubbleColorPreset,
        customChatColorId
      FROM conversations
      ORDER BY id ASC;
      `).all().map(e=>ac(e))}function Fl(e){return e.prepare(`
      SELECT id FROM conversations ORDER BY id ASC;
      `).all().map(e=>e.id)}function Il(e,{query:n,options:r,conversationId:a,contactServiceIdsMatchingQuery:o,filterByUnread:s}){let{limit:c=a?100:500}=r??{},l=vc(e,`only temp table use`),u=l.signalTokenize(n).map(e=>`"${e.replace(/"/g,`""`)}"*`).join(` `);return u?l.transaction(()=>{l.exec(`
      CREATE TEMP TABLE tmp_results(rowid INTEGER PRIMARY KEY ASC);
      CREATE TEMP TABLE tmp_filtered_results(rowid INTEGER PRIMARY KEY ASC);
      `),l.prepare(`
        INSERT INTO tmp_results (rowid)
        SELECT
          rowid
        FROM
          messages_fts
        WHERE
          messages_fts.body MATCH $query;
      `).run({query:u});let[n,r]=t.Vn`
      INSERT INTO tmp_filtered_results (rowid)
      SELECT
        tmp_results.rowid
      FROM
        tmp_results
      INNER JOIN
        messages ON messages.rowid = tmp_results.rowid
      WHERE
        ${a==null?t.Un`TRUE`:t.Un`messages.conversationId = ${a}`} AND
        ${s?t.Un`messages.readStatus = ${t.Hn(i.rt.Unread)}`:t.Un`TRUE`}
      ORDER BY messages.received_at DESC, messages.sent_at DESC
      LIMIT ${c};
    `;l.prepare(n).run(r);let d=t.Un`
      SELECT
        messages.rowid,
        ${t.vn},
        snippet(messages_fts, -1, ${i.Dr}, ${i.Or}, ${i.kr}, 10) AS ftsSnippet
      FROM tmp_filtered_results
      INNER JOIN messages_fts
        ON messages_fts.rowid = tmp_filtered_results.rowid
      INNER JOIN messages
        ON messages.rowid = tmp_filtered_results.rowid
      WHERE
        messages_fts.body MATCH ${u}
      ORDER BY messages.received_at DESC, messages.sent_at DESC
      LIMIT ${c}
    `,f;if(o?.length){let[e,n]=t.Vn`
        SELECT
          messages.rowid as rowid,
          ${t.Gn(t._n.map(e=>{let n=t.Wn(e);return t.Un`
            COALESCE(messages.${n}, ftsResults.${n}) AS ${n}
          `}))},
          ftsResults.ftsSnippet,
          mentionAci,
          start as mentionStart,
          length as mentionLength
        FROM mentions
        INNER JOIN messages
        ON
          messages.id = mentions.messageId
          AND mentions.mentionAci IN (
            ${t.Gn(o)}
          )
          AND ${a?t.Un`messages.conversationId = ${a}`:`1 IS 1`}
          AND messages.isViewOnce IS NOT 1
          AND messages.storyId IS NULL
        FULL OUTER JOIN (
          ${d}
        ) as ftsResults
        USING (rowid)
        GROUP BY rowid
        ORDER BY received_at DESC, sent_at DESC
        LIMIT ${c};
        `;f=l.prepare(e).all(n)}else{let[e,n]=t.Vn`${d};`;f=l.prepare(e).all(n)}l.exec(`
      DROP TABLE tmp_results;
      DROP TABLE tmp_filtered_results;
      `);let p=N(e,f);return f.map((e,n)=>{let r=p[n];return t.ca(r,`Missing message`),{...r,ftsSnippet:e.ftsSnippet,mentionAci:e.mentionAci,mentionStart:e.mentionStart,mentionLength:e.mentionLength}})})():[]}function Ll(e,t){return e.prepare(`
    SELECT count(1)
    FROM messages
    WHERE conversationId = $conversationId AND isStory = 1;
    `,{pluck:!0}).get({conversationId:t})??0}function Rl(e,n){return n===void 0?t.An(e,`messages`):e.prepare(`
    SELECT count(1)
    FROM messages
    WHERE conversationId = $conversationId;
    `,{pluck:!0}).get({conversationId:n})??0}function zl(e,t){return e.prepare(`
  SELECT EXISTS(
    SELECT 1 FROM messages
    INDEXED BY message_user_initiated
    WHERE
      conversationId IS $conversationId AND
      isUserInitiatedMessage IS 1
  );
  `,{pluck:!0}).get({conversationId:t})!==0}function Bl(e,n,r=5){return e.transaction(()=>{let[i,a]=t.Vn`
    SELECT ${t.vn}
    FROM messages
    INDEXED BY messages_by_date_addressable
    WHERE
      conversationId IS ${n} AND
      isAddressableMessage = 1
    ORDER BY received_at DESC, sent_at DESC
    LIMIT ${r};
  `;return N(e,e.prepare(i).all(a))})()}function Vl(e,n,r=5){return e.transaction(()=>{let[i,a]=t.Vn`
    SELECT ${t.vn}
    FROM messages
    INDEXED BY messages_by_date_addressable_nondisappearing
    WHERE
      expireTimer IS NULL AND
      conversationId IS ${n} AND
      isAddressableMessage = 1
    ORDER BY received_at DESC, sent_at DESC
    LIMIT ${r};
  `;return N(e,e.prepare(i).all(a))})()}function Hl(e,n){let[r,i]=t.Vn`
    DELETE FROM syncTasks
    WHERE id IS ${n}
  `;e.prepare(r).run(i)}function Ul(e,t,n){e.prepare(`
    DELETE FROM syncTasks
    WHERE id IN ( ${t.map(()=>`?`).join(`, `)} );
    `,{persistent:n}).run(t)}function Wl(e,n){t.Cn(e,n,(t,n)=>Ul(e,t,n))}function Gl(e,t){return e.transaction(()=>{t.forEach(t=>Kl(e,t))})()}function Kl(e,n){let{id:r,attempts:i,createdAt:a,data:o,envelopeId:s,sentAt:c,type:l}=n,[u,d]=t.Vn`
    INSERT INTO syncTasks (
      id,
      attempts,
      createdAt,
      data,
      envelopeId,
      sentAt,
      type
    ) VALUES (
      ${r},
      ${i},
      ${a},
      ${t.Ln(o)},
      ${s},
      ${c},
      ${l}
    )
  `;e.prepare(u).run(d)}function ql(e){let[n,r]=t.Vn`
    UPDATE syncTasks
    SET attempts = attempts + 1
  `;return e.transaction(()=>{e.prepare(n).run(r)})()}function Jl(e,n){let{previousRowId:r,incrementAttempts:i=!0,syncTaskTypes:a}=n;return e.transaction(()=>{let n=t.Un`ORDER BY rowid ASC`,o=t.Un`LIMIT 10000`,s=t.Un`rowid > ${r??0}`;a&&a.length>0&&(s=t.Un`${s} AND type IN (${t.Gn(a)})`);let[c,l]=t.Vn`
      DELETE FROM syncTasks
      WHERE
        attempts >= ${5} AND
        createdAt < ${Date.now()-t.sr*2}
    `,u=e.prepare(c).run(l);u.changes>0&&V.info(`dequeueOldestSyncTasks: Deleted ${u.changes} expired sync tasks`);let[d,f]=t.Vn`
      SELECT rowid, * FROM syncTasks
      WHERE ${s}
      ${n}
      ${o}
    `,p=e.prepare(d).all(f);if(!p.length)return{tasks:[],lastRowId:null};let m=p.at(0)?.rowid,h=p.at(-1)?.rowid;t.ca(m,`dequeueOldestSyncTasks: firstRowId is null`),t.ca(h,`dequeueOldestSyncTasks: lastRowId is null`);let g=p.map(e=>{let{rowid:n,...r}=e;return{...r,data:t.In(e.data)}});if(i){let n=t.Un`rowid >= ${m} AND rowid <= ${h}`;a&&a.length>0&&(n=t.Un`${n} AND type IN (${t.Gn(a)})`);let[r,i]=t.Vn`
        UPDATE syncTasks
        SET attempts = attempts + 1
        WHERE ${n}
        RETURNING id, attempts;
      `,o=e.prepare(r).all(i);if(Array.isArray(o)){let e=new Map(o.map(({id:e,attempts:t})=>[e,t]));g=g.map(t=>{let{id:n}=t,r=e.get(n)??t.attempts;return{...t,attempts:r}})}else V.error(`dequeueOldestSyncTasks: failed to get sync task attempts`)}return{tasks:g,lastRowId:h}})()}function Yl(e,t,{editHistoryIndex:n}){let{id:r,type:i,conversationId:a,sent_at:o,received_at:s,received_at_ms:c,isViewOnce:l}=t,u=t.attachments;if(u)for(let[t,d]of u.entries())K({db:e,messageId:r,messageType:i,conversationId:a,sentAt:o,receivedAt:s,receivedAtMs:c,attachmentType:`attachment`,attachment:d,orderInMessage:t,editHistoryIndex:n,isViewOnce:l});let{bodyAttachment:d}=t;d&&K({db:e,messageId:r,messageType:i,conversationId:a,sentAt:o,receivedAt:s,receivedAtMs:c,attachmentType:`long-message`,attachment:d,orderInMessage:0,editHistoryIndex:n,isViewOnce:l});let f=t.preview?.map(e=>e.image);if(f)for(let t=0;t<f.length;t+=1){let u=f[t];u&&K({db:e,messageId:r,messageType:i,conversationId:a,sentAt:o,receivedAt:s,receivedAtMs:c,attachmentType:`preview`,attachment:u,orderInMessage:t,editHistoryIndex:n,isViewOnce:l})}let p=t.quote?.attachments;if(p)for(let t=0;t<p.length;t+=1){let u=p[t];u?.thumbnail&&K({db:e,messageId:r,messageType:i,conversationId:a,sentAt:o,receivedAt:s,receivedAtMs:c,attachmentType:`quote`,attachment:u.thumbnail,orderInMessage:t,editHistoryIndex:n,isViewOnce:l})}let m=t.contact?.map(e=>e.avatar?.avatar);if(m)for(let t=0;t<m.length;t+=1){let u=m[t];u&&K({db:e,messageId:r,messageType:i,conversationId:a,sentAt:o,receivedAt:s,receivedAtMs:c,attachmentType:`contact`,attachment:u,orderInMessage:t,editHistoryIndex:n,isViewOnce:l})}let h=t.sticker?.data;h&&K({db:e,messageId:r,messageType:i,conversationId:a,sentAt:o,receivedAt:s,receivedAtMs:c,attachmentType:`sticker`,attachment:h,orderInMessage:0,editHistoryIndex:n,isViewOnce:l})}function Xl(e,n){let[r,i]=t.Vn`
    DELETE FROM message_attachments
    WHERE messageId = ${n.id};
  `;e.prepare(r).run(i),Yl(e,n,{editHistoryIndex:null}),n.editHistory?.forEach((t,r)=>{Yl(e,{id:n.id,type:n.type,conversationId:n.conversationId,sent_at:t.timestamp,isViewOnce:n.isViewOnce,...t},{editHistoryIndex:r})})}function K({db:e,messageId:n,messageType:r,conversationId:i,sentAt:a,receivedAt:o,receivedAtMs:s,attachmentType:c,attachment:l,orderInMessage:u,editHistoryIndex:d,isViewOnce:f}){let p={messageId:n,messageType:r,editHistoryIndex:d??-1,attachmentType:c,orderInMessage:u,conversationId:i,sentAt:a,receivedAt:o,receivedAtMs:s,clientUuid:l.clientUuid,size:l.size,duration:l.duration,contentType:l.contentType,path:l.path,localKey:l.localKey,plaintextHash:l.plaintextHash,caption:l.caption,blurHash:l.blurHash,height:l.height,width:l.width,digest:l.digest,key:l.key,fileName:l.fileName,downloadPath:l.downloadPath,transcodingTargetQuality:l.transcodingTargetQuality,transitCdnKey:l.cdnKey??l.cdnId,transitCdnNumber:l.cdnNumber,transitCdnUploadTimestamp:l.uploadTimestamp,backupCdnNumber:l.backupCdnNumber,incrementalMac:l.incrementalMac,incrementalMacChunkSize:l.chunkSize,thumbnailPath:l.thumbnail?.path,thumbnailSize:l.thumbnail?.size,thumbnailContentType:l.thumbnail?.contentType,thumbnailLocalKey:l.thumbnail?.localKey,thumbnailVersion:l.thumbnail?.version,screenshotPath:l.screenshot?.path,screenshotSize:l.screenshot?.size,screenshotContentType:l.screenshot?.contentType,screenshotLocalKey:l.screenshot?.localKey,screenshotVersion:l.screenshot?.version,backupThumbnailPath:l.thumbnailFromBackup?.path,backupThumbnailSize:l.thumbnailFromBackup?.size,backupThumbnailContentType:l.thumbnailFromBackup?.contentType,backupThumbnailLocalKey:l.thumbnailFromBackup?.localKey,backupThumbnailVersion:l.thumbnailFromBackup?.version,storyTextAttachmentJson:l.textAttachment?t.Ln(l.textAttachment):void 0,localBackupPath:l.localBackupPath,flags:l.flags,error:t.Tn(l.error),wasTooBig:t.Tn(l.wasTooBig),backfillError:t.Tn(l.backfillError),isCorrupted:t.Tn(l.isCorrupted),isViewOnce:t.Tn(f),copiedFromQuotedAttachment:`copied`in l?t.Tn(l.copied):void 0,version:l.version,pending:t.Tn(l.pending),audioWaveform:l.audioWaveform==null?void 0:new Uint8Array(l.audioWaveform)};try{let n=t.z(p);e.prepare(`
        INSERT OR REPLACE INTO message_attachments
          (${t.gn.join(`, `)})
        VALUES
          (${t.gn.map(e=>`$${e}`).join(`, `)});
      `).run(n)}catch(n){V.error(`Failed to save to message_attachments`,t.co(n));let r=t.Ma(Ds,p);e.prepare(`
        INSERT OR REPLACE INTO message_attachments
          (${t.gn.join(`, `)})
        VALUES
          (${t.gn.map(e=>`$${e}`).join(`, `)});
      `).run(r),V.info(`Recovered from invalid message_attachment save`)}l.reuseToken!=null&&$l(e,l)}function Zl(e,{plaintextHash:n,version:r,contentType:i}){if(!t.Ii(n)){V.error(`getAndProtectExistingAttachmentPath: Invalid plaintextHash`);return}if(r<2){V.error(`getAndProtectExistingAttachmentPath: Invalid version`,r);return}let[a,s]=t.Vn`
    SELECT
      path,
      version,
      localKey,
      width,
      height,
      thumbnailPath,
      thumbnailLocalKey,
      thumbnailVersion,
      thumbnailContentType,
      thumbnailSize,
      screenshotPath,
      screenshotLocalKey,
      screenshotVersion,
      screenshotContentType,
      screenshotSize
    FROM message_attachments
    WHERE
      plaintextHash = ${n} AND
      path IS NOT NULL AND
      version = ${r} AND
      contentType = ${i}
    LIMIT 1;
  `;return e.transaction(()=>{let n=e.prepare(a).get(s);if(!n)return;let r=(0,o.randomBytes)(16).toString(`hex`),[i,c]=t.Vn`
      WITH existingMessageAttachmentPaths(path) AS (
        VALUES
          (${n.path}),
          (${n.thumbnailPath}),
          (${n.screenshotPath})
      )
      INSERT OR REPLACE INTO attachments_protected_from_deletion(path, reuseToken)
      SELECT path, ${r}
      FROM existingMessageAttachmentPaths
      WHERE path IS NOT NULL;
    `;return e.prepare(i).run(c),{...n,reuseToken:r}})()}function Ql(e,{path:n}){let r=(0,o.randomBytes)(16).toString(`hex`),[i,a]=t.Vn`
    INSERT OR REPLACE INTO attachments_protected_from_deletion
      (path, reuseToken)
    VALUES
      (${n}, ${r});
  `;return e.prepare(i).run(a),r}function $l(e,n){let{reuseToken:r}=n;if(!r)return;let{externalAttachments:a}=i.s(n);if(!a.size)return;let[o,s]=t.Vn`
    DELETE FROM attachments_protected_from_deletion
    WHERE reuseToken = ${r}
    AND path IN (${t.Gn([...a])});
  `;e.prepare(o).run(s)}function eu(e){e.prepare(`DELETE FROM attachments_protected_from_deletion`).run()}function tu(e){return e.prepare(`SELECT DISTINCT path FROM attachments_protected_from_deletion`,{pluck:!0}).all()}function nu(e,n){let[r,i]=t.Vn`
    SELECT EXISTS (
      SELECT 1 FROM attachments_protected_from_deletion
        WHERE path = ${n}
      UNION ALL
        SELECT 1 FROM message_attachments
          WHERE
            path = ${n} OR
            thumbnailPath = ${n} OR
            screenshotPath = ${n} OR
            backupThumbnailPath = ${n}
    );
  `;return e.prepare(r,{pluck:!0}).get(i)===0}function ru(e,n){let[r,i]=t.Vn`
    SELECT
      key,
      digest,
      transitCdnKey AS cdnKey,
      transitCdnNumber AS cdnNumber,
      transitCdnUploadTimestamp AS uploadTimestamp,
      incrementalMac,
      incrementalMacChunkSize as chunkSize
    FROM message_attachments
    INDEXED BY message_attachments_plaintextHash
    WHERE
      plaintextHash = ${n} AND
      key IS NOT NULL AND
      digest IS NOT NULL AND
      transitCdnKey IS NOT NULL AND
      transitCdnNumber IS NOT NULL AND
      transitCdnUploadTimestamp IS NOT NULL
    ORDER BY transitCdnUploadTimestamp DESC
    LIMIT 1
  `;return e.prepare(r).get(i)}function iu(e,n){let[r,i]=t.Vn`
    DELETE FROM message_attachments
      WHERE sentAt = ${n};`;e.prepare(r).run(i)}function au(e,n,r){let{alreadyInTransaction:a,forceSave:o,jobToInsert:s,ourAci:c}=r;if(!a)return e.transaction(()=>au(e,n,{...r,alreadyInTransaction:!0}))();let{body:l,conversationId:u,id:d,isErased:f,isViewOnce:p,mentionsMe:m,received_at:h,received_at_ms:g,schemaVersion:_,sent_at:v,serverGuid:y,source:b,sourceServiceId:x,sourceDevice:S,storyId:ee,timestamp:te,type:C,readStatus:ne,expireTimer:re,expirationStartTimestamp:ie,seenStatus:ae,serverTimestamp:oe,unidentifiedDeliveryReceived:se,hasUnreadPollVotes:ce,...le}=n,{attachments:ue,groupV2Change:de}=n,fe=ae;ue&&t.ca(ue.every(e=>!e.data&&!e.screenshotData&&!e.screenshot?.data&&!e.thumbnail?.data),`Attempting to save a message with binary attachment data`),ne===i.rt.Unread&&fe!==i.w.Unseen&&(V.warn(`saveMessage: Message ${d}/${C} is unread but had seenStatus=${fe}. Forcing to UnseenStatus.Unseen.`),n={...n,seenStatus:i.w.Unseen},fe=i.w.Unseen);let w={...le},pe=u!=null&&v!=null;pe||V.error(`saveMessage: saving message without conversationId or sent_at!`,{conversationId:u,sent_at:v});let me=pe&&r._testOnlyAvoidNormalizingAttachments!==!0;me&&(delete w.attachments,delete w.bodyAttachment,delete w.preview,delete w.quote,delete w.contact,delete w.sticker,delete w.editHistory,w.preview=n.preview?.map(e=>B(e,`image`)),w.quote=n.quote?{...n.quote,attachments:n.quote.attachments.map(e=>B(e,`thumbnail`))}:void 0,w.contact=n.contact?.map(e=>({...e,avatar:B(e.avatar,`avatar`)})),w.sticker=n.sticker?B(n.sticker,`data`):void 0,w.editHistory=n.editHistory?.map(e=>{let t={...e};return delete t.attachments,delete t.bodyAttachment,t.quote=e.quote?{...e.quote,attachments:e.quote.attachments.map(e=>B(e,`thumbnail`))}:void 0,t.preview=e.preview?.map(e=>B(e,`image`)),t}));let he=n.attachments?.filter(e=>e.path!=null),ge={id:d,body:l||null,conversationId:u,expirationStartTimestamp:ie||null,expireTimer:re||null,hasAttachments:+((he?.length??0)>0),hasFileAttachments:+!!he?.some(i.Bn),hasVisualMediaAttachments:+!!he?.some(i.Jn),hasUnreadPollVotes:+!!ce,isChangeCreatedByUs:+(de?.from===c),isErased:+!!f,isViewOnce:+!!p,mentionsMe:+!!m,received_at:h||null,received_at_ms:g||null,schemaVersion:_||0,serverGuid:y||null,sent_at:v||null,source:b||null,sourceServiceId:x||null,sourceDevice:S||null,storyId:ee||null,type:C||null,timestamp:te??0,readStatus:ne??null,seenStatus:fe??i.w.NotApplicable,serverTimestamp:oe??null,unidentifiedDeliveryReceived:+!!se};if(d&&!o){let r=e.prepare(`
        UPDATE messages SET
          ${t.yn.map(e=>`${e} = $${e}`).join(`, `)}
        WHERE id = $id;
      `).run({...ge,json:t.Ln(w)});return r.changes===0?d:(me&&Xl(e,n),s&&X(e,s),t.ca(r.changes===1,`One row should have been changed`),d)}let _e=d||i.D(n.received_at).id;return e.prepare(`
    INSERT INTO messages (
      ${t._n.join(`, `)}
    ) VALUES (
      ${t._n.map(e=>`$${e}`).join(`, `)}
    );
    `).run({...ge,id:_e,json:t.Ln(w)}),me&&Xl(e,n),s&&X(e,s),_e}function ou(e,t,n){return e.transaction(()=>{let r=[];for(let i of t)r.push(au(e,i,{...n,alreadyInTransaction:!0}));return r})()}function su(e,n,r){try{return ou(e,n,r),{failedIndices:[]}}catch{V.error(`saveMessagesIndividually: Failed to save messages in one transaction, falling over to individual saves`)}return e.transaction(()=>{let i=[];return n.forEach((n,a)=>{try{au(e,n,r)}catch(e){V.error(`saveMessagesIndividually: failed to save message`,t.co(e)),i.push(a)}}),{failedIndices:i}})()}function cu(e,t){e.prepare(`DELETE FROM messages WHERE id = $id;`).run({id:t})}function lu(e,t,n){e.prepare(`
    DELETE FROM messages
    WHERE id IN ( ${t.map(()=>`?`).join(`, `)} );
    `,{persistent:n}).run(t)}function uu(e,n){t.Cn(e,n,(t,n)=>lu(e,t,n))}function du(e,n){return e.transaction(()=>{let r=e.prepare(`
      SELECT ${t._n.join(`, `)}
      FROM messages
      WHERE id = $id;
    `).get({id:n});if(r)return M(e,r)})()}function fu(e,n){return e.transaction(()=>t.Cn(e,n,(n,r)=>N(e,e.prepare(`
          SELECT ${t._n.join(`, `)}
          FROM messages
          WHERE id IN (
            ${Array(n.length).fill(`?`).join(`,`)}
          );`,{persistent:r}).all(n))))()}function pu(e){return e.transaction(()=>N(e,e.prepare(`
      SELECT ${t._n.join(`, `)}
      FROM messages ORDER BY id ASC
    `).all()))()}function mu(e){e.exec(`
    DELETE FROM messages;
    INSERT INTO messages_fts(messages_fts) VALUES('optimize');
  `)}function hu(e){return e.prepare(`SELECT id FROM messages ORDER BY id ASC;`).all().map(e=>e.id)}function gu(e,n,r,i,a){return e.transaction(()=>{let o=n===r?t.Un`(messages.sourceServiceId = ${r} OR messages.type IS 'outgoing')`:t.Un`(messages.sourceServiceId = ${r})`,s=t.Un`
      SELECT ${t.vn}
      FROM edited_messages
      INNER JOIN messages ON
        messages.id = edited_messages.messageId
      WHERE ${o}
        AND edited_messages.sentAt = ${i}
    `,c=t.Un`
      SELECT ${t.vn}
      FROM messages
      WHERE ${o}
        AND messages.sent_at = ${i}
    `,[l,u]=a.includeEdits?t.Vn`${s} UNION ${c} LIMIT 2;`:t.Vn`${c} LIMIT 2;`,[d,...f]=e.prepare(l).all(u);return f.length>0&&V.warn(`getMessageByAuthorAciAndSentAt(${r}, ${i}): More than one message found`),d==null?null:M(e,d)})()}function q(e,t){return _u(e,t).predicate}function _u(e,n){return n&&e===void 0?{predicate:t.Un`NULL IS NULL`,isFilteringOnStoryId:!1}:{predicate:t.Un`storyId IS ${e??null}`,isFilteringOnStoryId:!0}}function vu(e,{conversationId:n,includeStoryReplies:r,readMessageReceivedAt:a,storyId:o,readAt:s,now:c=Date.now()}){return e.transaction(()=>{let l=s==null?c:Math.min(c,s),{predicate:u,isFilteringOnStoryId:d}=_u(o,r),f=t.Un`
      UPDATE messages
      INDEXED BY messages_conversationId_expirationStartTimestamp
      SET
        expirationStartTimestamp = ${l}
      WHERE
        conversationId = ${n} AND
        ${u} AND
        type IS NOT 'outgoing' AND
        type IS NOT 'call-history' AND
        hasExpireTimer IS 1 AND
        received_at <= ${a}
    `,[p,m]=t.Vn`
      ${f} AND
        expirationStartTimestamp IS NULL;
    `;e.prepare(p).run(m);let[h,g]=t.Vn`
      ${f} AND
        expirationStartTimestamp > ${l};
    `;e.prepare(h).run(g);let _=d?t.Un`messages_unseen_with_story`:t.Un`messages_unseen_no_story`,[v,y]=t.Vn`
      SELECT
        id, readStatus, expirationStartTimestamp, sent_at, source, sourceServiceId, type
        FROM messages
        INDEXED BY ${_}
        WHERE
          conversationId = ${n} AND
          seenStatus = ${i.w.Unseen} AND
          isStory = 0 AND
          ${u} AND
          received_at <= ${a}
        ORDER BY received_at DESC, sent_at DESC;
    `,b=e.prepare(v).all(y),[x,S]=t.Vn`
      UPDATE messages
        INDEXED BY ${_}
        SET
          readStatus = ${i.rt.Read},
          seenStatus = ${i.w.Seen}
        WHERE
          conversationId = ${n} AND
          seenStatus = ${i.w.Unseen} AND
          isStory = 0 AND
          ${u} AND
          received_at <= ${a};
       `;return e.prepare(x).run(S),b.map(e=>({originalReadStatus:e.readStatus==null?void 0:e.readStatus,readStatus:i.rt.Read,seenStatus:i.w.Seen,id:e.id,expirationStartTimestamp:t.L(e.expirationStartTimestamp),sent_at:e.sent_at||0,source:t.L(e.source),sourceServiceId:t.L(e.sourceServiceId),type:e.type}))})()}function yu(e,{conversationId:t,readMessageReceivedAt:n,storyId:r}){return e.prepare(`
        UPDATE reactions
        INDEXED BY reactions_unread
        SET unread = 0
        WHERE
          conversationId = $conversationId AND
          unread >= 1 AND
          EXISTS (
            SELECT 1
            FROM messages
            WHERE messages.id = reactions.messageId
              AND messages.received_at <= $readMessageReceivedAt
              AND messages.storyId IS $storyId
          )
        RETURNING targetAuthorAci, targetTimestamp, messageId;
      `).all({conversationId:t,readMessageReceivedAt:n,storyId:r||null})}function bu(e,t,n){return e.transaction(()=>{let r=e.prepare(`
          SELECT *
          FROM reactions
          WHERE
            targetAuthorAci = $targetAuthorAci AND
            targetTimestamp = $targetTimestamp AND
            unread = 1
          ORDER BY rowId DESC
          LIMIT 1;
        `).get({targetAuthorAci:t,targetTimestamp:n});return e.prepare(`
        UPDATE reactions SET
        unread = 0 WHERE
        targetAuthorAci = $targetAuthorAci AND
        targetTimestamp = $targetTimestamp;
      `).run({targetAuthorAci:t,targetTimestamp:n}),r})()}function xu(e,{conversationId:t,readMessageReceivedAt:n}){return e.transaction(()=>e.prepare(`
        UPDATE messages
        INDEXED BY messages_unread_poll_votes
        SET hasUnreadPollVotes = 0
        WHERE
          conversationId = $conversationId AND
          hasUnreadPollVotes = 1 AND
          received_at <= $readMessageReceivedAt AND
          type IS 'outgoing'
        RETURNING id, conversationId, sent_at AS targetTimestamp, type;
      `).all({conversationId:t,readMessageReceivedAt:n}))()}function Su(e,n){return e.transaction(()=>{let r=e.prepare(`
        UPDATE messages
        SET hasUnreadPollVotes = 0
        WHERE
          sent_at = $sent_at AND
          hasUnreadPollVotes = 1 AND
          type IS 'outgoing'
        RETURNING ${t._n.join(`, `)};
      `).get({sent_at:n});if(r)return M(e,r)})()}function Cu(e,n,r){let[i,a]=t.Vn`
    SELECT * FROM reactions
    WHERE fromId IS ${n} AND timestamp IS ${r}
  `;return e.prepare(i).get(a)}function wu(e,{conversationId:t,emoji:n,fromId:r,messageId:a,messageReceivedAt:o,targetAuthorAci:s,targetTimestamp:c,timestamp:l},{readStatus:u}){e.prepare(`INSERT INTO reactions (
      conversationId,
      emoji,
      fromId,
      messageId,
      messageReceivedAt,
      targetAuthorAci,
      targetTimestamp,
      timestamp,
      unread
    ) VALUES (
      $conversationId,
      $emoji,
      $fromId,
      $messageId,
      $messageReceivedAt,
      $targetAuthorAci,
      $targetTimestamp,
      $timestamp,
      $unread
    );`).run({conversationId:t,emoji:n,fromId:r,messageId:a,messageReceivedAt:o,targetAuthorAci:s,targetTimestamp:c,timestamp:l,unread:+(u===i.t.Unread)})}function Tu(e,{emoji:t,fromId:n,targetAuthorServiceId:r,targetTimestamp:i}){e.prepare(`DELETE FROM reactions WHERE
      emoji = $emoji AND
      fromId = $fromId AND
      targetAuthorAci = $targetAuthorAci AND
      targetTimestamp = $targetTimestamp;`).run({emoji:t,fromId:n,targetAuthorAci:r,targetTimestamp:i})}function Eu(e){return e.prepare(`SELECT * from reactions;`).all()}function Du(e){e.prepare(`DELETE from reactions;`).run()}var J=function(e){return e.Older=`Older`,e.Newer=`Newer`,e}(J||{});function Ou(e,n,{limit:r=100,messageId:i,receivedAt:a=Number.MAX_VALUE,sentAt:o=Number.MAX_VALUE}={}){let s={first:t.Un`received_at = ${a} AND sent_at < ${o}`,second:t.Un`received_at < ${a}`},c=e=>t.Un`
    SELECT ${t.vn}
    FROM messages
    WHERE
      (${i??null} IS NULL OR id IS NOT ${i??null}) AND
      isStory IS 0 AND
      storyId IS ${n} AND
      (
        ${e}
      )
  `,[l,u]=t.Vn`${t.Un`
    SELECT first.* FROM (${c(s.first)}) as first
    UNION ALL
    SELECT second.* FROM (${c(s.second)}) as second
    ORDER BY received_at DESC, sent_at DESC
  `} LIMIT ${r}`;return e.transaction(()=>N(e,e.prepare(l).all(u)))()}function ku(e,n,{conversationId:r,includeStoryReplies:i,limit:a=100,messageId:o,receivedAt:s=n===J.Older?Number.MAX_VALUE:0,sentAt:c=n===J.Older?Number.MAX_VALUE:0,requireVisualMediaAttachments:l,requireFileAttachments:u,storyId:d}){let f,p;n===J.Older?(f={first:t.Un`received_at = ${s} AND sent_at < ${c}`,second:t.Un`received_at < ${s}`},p=t.Un`DESC`):(f={first:t.Un`received_at = ${s} AND sent_at > ${c}`,second:t.Un`received_at > ${s}`},p=t.Un`ASC`);let m=n===J.Older||l||u,h=e=>t.Un`
    SELECT ${t.vn}
    FROM messages WHERE
      conversationId = ${r} AND
      ${m?t.Un`(${o??null} IS NULL OR id IS NOT ${o??null}) AND`:t.Un``}
      ${l?t.Un`hasVisualMediaAttachments IS 1 AND isViewOnce IS 0 AND`:t.Un``}
      ${u?t.Un`hasFileAttachments IS 1 AND isViewOnce IS 0 AND`:t.Un``}
      isStory IS 0 AND
      (${q(d,i)}) AND
      (
        ${e}
      )
      ORDER BY received_at ${p}, sent_at ${p}
  `,[g,_]=t.Vn`
    SELECT first.* FROM (${h(f.first)}) as first
    UNION ALL
    SELECT second.* FROM (${h(f.second)}) as second
    LIMIT ${a}
  `;return e.transaction(()=>{let t=e.prepare(g).all(_);return n===J.Older&&t.reverse(),N(e,t)})()}function Au(e,t){return ku(e,J.Older,t)}function ju(e,{conversationId:n,sourceServiceId:r}){return e.transaction(()=>{let[i,a]=t.Vn`
    SELECT ${t.vn}
    FROM messages
    WHERE
      isStory = 1 AND
      (${n??null} IS NULL OR
        conversationId IS ${n??null}) AND
      (${r??null} IS NULL OR
        sourceServiceId IS ${r??null})
    ORDER BY received_at ASC, sent_at ASC;
  `,o=e.prepare(i).all(a),[s,c]=t.Vn`
    SELECT DISTINCT storyId
    FROM messages
    WHERE storyId IS NOT NULL
  `,l=e.prepare(s,{pluck:!0}).all(c),[u,d]=t.Vn`
    SELECT DISTINCT storyId
    FROM messages
    WHERE (
      storyId IS NOT NULL AND
      type IS 'outgoing'
    )
  `,f=e.prepare(u,{pluck:!0}).all(d),p=new Set(l),m=new Set(f);return N(e,o).map(e=>({...e,hasReplies:p.has(e.id),hasRepliesFromSelf:m.has(e.id)}))})()}function Mu(e,t){return ku(e,J.Newer,t)}function Nu(e,n,{storyId:r,includeStoryReplies:i}){let[a,o]=t.Vn`
    SELECT received_at, sent_at, id FROM messages WHERE
        conversationId = ${n} AND
        isStory IS 0 AND
        (${q(r,i)})
      ORDER BY received_at ASC, sent_at ASC
      LIMIT 1;
  `,s=e.prepare(a).get(o);if(s)return s}function Pu(e,n,{storyId:r,includeStoryReplies:i}){let[a,o]=t.Vn`
    SELECT received_at, sent_at, id FROM messages WHERE
        conversationId = ${n} AND
        isStory IS 0 AND
        (${q(r,i)})
      ORDER BY received_at DESC, sent_at DESC
      LIMIT 1;
  `,s=e.prepare(a).get(o);if(s)return s}function Fu(e,n,r){let{after:i,before:a,includeStoryReplies:o}=r,[s,c]=t.Vn`
    SELECT id
    FROM messages
    WHERE
      conversationId = ${n} AND
      (${q(void 0,o)}) AND
      isStory IS 0 AND
      (
        received_at > ${i.received_at}
        OR (received_at = ${i.received_at} AND sent_at > ${i.sent_at})
      ) AND (
        received_at < ${a.received_at}
        OR (received_at = ${a.received_at} AND sent_at < ${a.sent_at})
      )
    ORDER BY received_at ASC, sent_at ASC;
  `;return e.prepare(s).all(c).map(e=>e.id)}function Iu(e,{conversationId:n,lastSelectedMessage:r,deletedMessageIds:i,storyId:a,includeStoryReplies:o}){function s(s){let c=s?t.Un`ASC`:t.Un`DESC`,l=s?t.Un`>`:t.Un`<`,{received_at:u,sent_at:d}=r,[f,p]=t.Vn`
      SELECT id FROM messages WHERE
        conversationId = ${n} AND
        (${q(a,o)}) AND
        isStory IS 0 AND
        id NOT IN (${t.Gn(i)}) AND
        type IN ('incoming', 'outgoing')
        AND (
          (received_at = ${u} AND sent_at ${l} ${d}) OR
          received_at ${l} ${u}
        )
      ORDER BY received_at ${c}, sent_at ${c}
      LIMIT 1
    `;return e.prepare(f,{pluck:!0}).get(p)}return s(!0)??s(!1)??null}function Lu(e,{conversationId:n,includeStoryReplies:r}){return e.transaction(()=>{let i=e.prepare(`
      SELECT ${t._n.join(`, `)} FROM messages
      INDEXED BY messages_activity
      WHERE
        conversationId IS $conversationId AND
        shouldAffectActivity IS 1 AND
        isTimerChangeFromSync IS 0 AND
        ${r?``:`storyId IS NULL AND`}
        isGroupLeaveEventFromOther IS 0
      ORDER BY received_at DESC, sent_at DESC
      LIMIT 1;
      `).get({conversationId:n});if(i)return M(e,i)})()}function Ru(e,{conversationId:n,includeStoryReplies:r}){let i=r?`messages_preview`:`messages_preview_without_story`;return e.transaction(()=>{let a=e.prepare(`
      SELECT ${t._n.join(`, `)}, expiresAt FROM (
        SELECT ${t._n.join(`, `)}, expiresAt FROM messages
        INDEXED BY ${i}
        WHERE
          conversationId IS $conversationId AND
          shouldAffectPreview IS 1 AND
          isGroupLeaveEventFromOther IS 0
          ${r?``:`AND storyId IS NULL`}
        ORDER BY received_at DESC, sent_at DESC
      )
      WHERE likely(expiresAt > $now)
      LIMIT 1
    `).get({conversationId:n,now:Date.now()});return a?M(e,a):void 0})()}function zu(e,{conversationId:t,includeStoryReplies:n}){return e.transaction(()=>({activity:Lu(e,{conversationId:t,includeStoryReplies:n}),preview:Ru(e,{conversationId:t,includeStoryReplies:n}),hasUserInitiatedMessages:zl(e,t)}))()}function Bu(e,{conversationId:n}){return e.transaction(()=>{let r=e.prepare(`
      SELECT ${t._n.join(`, `)} FROM messages WHERE
        conversationId = $conversationId
      ORDER BY received_at DESC, sent_at DESC
      LIMIT 1;
      `).get({conversationId:n});if(r)return M(e,r)})()}function Vu(e,n,{storyId:r,includeStoryReplies:a}){let[o,s]=t.Vn`
    SELECT received_at, sent_at, id FROM messages WHERE
      conversationId = ${n} AND
      seenStatus = ${i.w.Unseen} AND
      isStory IS 0 AND
      (${q(r,a)})
    ORDER BY received_at ASC, sent_at ASC
    LIMIT 1;
  `,c=e.prepare(o).get(s);if(c)return c}function Hu(e,n,r){let[a,o]=t.Vn`
      SELECT received_at, sent_at, id FROM messages WHERE
        conversationId = ${n} AND
        readStatus = ${i.rt.Unread} AND
        mentionsMe IS 1 AND
        isStory IS 0 AND
        (${q(r.storyId,r.includeStoryReplies)})
      ORDER BY received_at ASC, sent_at ASC
      LIMIT 1;
      `;return e.prepare(a).get(o)}function Uu(e,n,{storyId:r,includeStoryReplies:a}){let[o,s]=t.Vn`
    SELECT count(1)
    FROM messages
    WHERE
      conversationId = ${n} AND
      readStatus = ${i.rt.Unread} AND
      isStory IS 0 AND
      (${q(r,a)})
  `;return e.prepare(o,{pluck:!0}).get(s)??0}function Wu(e,n,{storyId:r,includeStoryReplies:a}){let[o,s]=t.Vn`
    SELECT count(1)
    FROM messages
    WHERE
      conversationId = ${n} AND
      readStatus = ${i.rt.Unread} AND
      mentionsMe IS 1 AND
      isStory IS 0 AND
      (${q(r,a)})
  `;return e.prepare(o,{pluck:!0}).get(s)??0}function Gu(e,n,{storyId:r,includeStoryReplies:a}){let[o,s]=t.Vn`
    SELECT count(1)
      FROM messages
      WHERE
        conversationId = ${n} AND
        seenStatus = ${i.w.Unseen} AND
        isStory IS 0 AND
        (${q(r,a)})
  `;return e.prepare(o,{pluck:!0}).get(s)??0}function Ku(e,t){let{conversationId:n}=t;return{oldest:Nu(e,n,t),newest:Pu(e,n,t),oldestUnseen:Vu(e,n,t),totalUnseen:Gu(e,n,t)}}function qu(e,t){return e.transaction(()=>({older:ku(e,J.Older,t),newer:ku(e,J.Newer,t),metrics:Ku(e,t)}))()}function Ju(e){let[n]=t.Vn`
    SELECT * FROM callsHistory;
  `;return e.prepare(n).all()}function Yu(e){let[n,r]=t.Vn`
    DELETE FROM callsHistory;
  `;e.prepare(n).run(r)}function Xu(e,n){return e.transaction(()=>{let r=dd(e,n);if(r==null)return V.warn(`clearCallHistory: Target call not found`),[];let{timestamp:a}=r,[o,s]=t.Vn`
      SELECT roomId
      FROM callLinks
      WHERE callLinks.adminKey IS NOT NULL;
    `,[c,l]=t.Vn`
      SELECT callsHistory.callId
      FROM callsHistory
      WHERE
        (
          -- Prior calls
          (callsHistory.timestamp <= ${a})
          -- Unused call links
          OR (
            callsHistory.mode IS ${sd} AND
            callsHistory.status IS ${ad}
          )
        ) AND
        callsHistory.peerId NOT IN (${t.Gn(e.prepare(o,{pluck:!0}).all(s))});
    `,u=e.prepare(c,{pluck:!0}).all(l),d=[];return t.Cn(e,u,(n,r)=>{let a=t.Gn(n),[o,s]=t.Vn`
        UPDATE callsHistory
        SET
          status = ${i.vt.Deleted},
          timestamp = ${Date.now()}
        WHERE callsHistory.callId IN (${a});
      `;e.prepare(o,{persistent:r}).run(s);let[c,l]=t.Vn`
        DELETE FROM messages
        WHERE messages.type IS 'call-history'
        AND messages.callId IN (${a})
        RETURNING id;
      `,u=e.prepare(c,{pluck:!0,persistent:r}).all(l);d=d.concat(u)}),d})()}function Zu(e,n){let[r,a]=t.Vn`
    UPDATE callsHistory
    SET
      status = ${i.vt.Deleted},
      timestamp = ${Date.now()}
    WHERE callId = ${n}
  `;e.prepare(r).run(a)}function Qu(e){return e.transaction(()=>{let[n,r]=t.Vn`
        DELETE FROM messages
        WHERE messages.id IN (
          SELECT messages.id FROM messages
          LEFT JOIN callsHistory ON callsHistory.callId IS messages.callId
          WHERE messages.type IS 'call-history'
          AND callsHistory.status IS ${id}
        )
      `;e.prepare(n).run(r)})()}function $u(e,n){return e.transaction(()=>{let[r,i]=t.Vn`
    SELECT ${t.vn}
    FROM messages
    WHERE conversationId = ${n.conversationId}
      AND type = 'call-history'
      AND callId = ${n.callId}
  `,a=e.prepare(r).get(i);if(a!=null)return M(e,a)})()}function ed(e,n,r){let[a,o]=t.Vn`
    SELECT * FROM callsHistory
    WHERE callId IS ${n}
    AND peerId IS ${r};
  `,s=e.prepare(a).get(o);if(s!=null)return t.Fa(i.Tt,s)}const td=t.Hn(i.rt.Read),nd=t.Hn(i.w.Unseen),rd=t.Hn(i.w.Seen),Y=t.Hn(i.ht.Missed),id=t.Hn(i.ht.Deleted),ad=t.Hn(i.ht.Pending),od=t.Hn(i.dt.Incoming),sd=t.Hn(i.mt.Adhoc),cd=t.Hn(14400*1e3);function ld(e){let[n,r]=t.Vn`
    SELECT DISTINCT(messages.conversationId) FROM messages
    INNER JOIN callsHistory ON callsHistory.callId = messages.callId
    WHERE messages.type IS 'call-history'
      AND messages.seenStatus IS ${nd}
      AND callsHistory.direction IS ${od}
  `;return e.prepare(n,{pluck:!0}).all(r)}function ud(e){let[n,r]=t.Vn`
    SELECT messages.conversationId, count(*) AS unreadCount FROM messages
    INNER JOIN callsHistory ON callsHistory.callId = messages.callId
    WHERE messages.type IS 'call-history'
      AND messages.seenStatus IS ${nd}
      AND callsHistory.direction IS ${od}
    GROUP BY messages.conversationId
  `,i=e.prepare(n).all(r),a={};for(let{conversationId:e,unreadCount:t}of i)a[e]=t;return a}function dd(e,n){let{callId:r,timestamp:a}=n;if(`peerId`in n){let{peerId:o}=n,s;if(r==null||o==null){let[r,i]=t.Vn`
        SELECT *
        FROM callsHistory
        WHERE ${o==null?t.Un`TRUE`:t.Un`callsHistory.peerId IS ${n.peerId}`}
          AND callsHistory.timestamp <= ${a}
        ORDER BY callsHistory.timestamp DESC
        LIMIT 1
      `;s=e.prepare(r).get(i)}else{let[r,i]=t.Vn`
        SELECT *
        FROM callsHistory
        WHERE callsHistory.peerId IS ${n.peerId}
          AND callsHistory.callId IS ${n.callId}
        LIMIT 1
      `;s=e.prepare(r).get(i)}return s==null?null:t.Fa(i.Tt,s)}if(`peerIdAsConversationId`in n&&`peerIdAsRoomId`in n)return dd(e,{callId:r,timestamp:a,peerId:n.peerIdAsConversationId})||dd(e,{callId:r,timestamp:a,peerId:n.peerIdAsRoomId})||null;throw Error(`Either peerId, or peerIdAsConversationId and peerIdAsRoomId must be present`)}function fd(e,n){let{peerId:r,mode:a}=n;if(a===i.mt.Adhoc)throw Error(`getConversationIdForCallHistory: Adhoc calls do not have conversations`);let[o,s]=t.Vn`
    SELECT id FROM conversations
    WHERE ${a===i.mt.Direct?t.Un`serviceId IS ${r}`:t.Un`groupId IS ${r}`}
  `,c=e.prepare(o,{pluck:!0}).get(s);return typeof c==`string`?c??null:(V.warn(`getConversationIdForCallHistory: Unknown conversation`),null)}function pd(e,n,r){let[i,a]=t.Vn`
    SELECT messages.received_at
    FROM messages
    WHERE messages.type IS 'call-history'
      AND messages.conversationId IS ${r}
      AND messages.callId IS ${n}
    LIMIT 1
  `,o=e.prepare(i,{pluck:!0}).get(a);if(o==null){V.warn(`getMessageReceivedAtForCall: Target call message not found`);return}return o}function md(e,n,r){let[a,o]=t.Vn`
    UPDATE messages
    SET
      readStatus = ${td},
      seenStatus = ${rd},
      json = json_patch(json, ${JSON.stringify({readStatus:i.rt.Read,seenStatus:i.w.Seen})}),
      expirationStartTimestamp = CASE
        WHEN messages.hasExpireTimer IS 1
          AND messages.expirationStartTimestamp IS NULL
        THEN
          ${r}
        ELSE
          expirationStartTimestamp
      END
    WHERE messages.type IS 'call-history'
    AND messages.callId IS ${n}
    RETURNING
      messages.id,
      messages.conversationId,
      messages.readStatus,
      messages.seenStatus,
      messages.expirationStartTimestamp
  `;return e.prepare(a).get(o)??null}function hd(e,n,r,a,o=!1){return e.transaction(()=>{let s=dd(e,n);if(s==null)return V.warn(`markAllCallHistoryRead: Target call not found`),[];let{callId:c}=s;t.ca(n.callId==null||c===n.callId,`Call ID must be the same as target if supplied`);let l,u;if(s.mode===i.mt.Adhoc)t.ca(!o,`markAllCallHistoryRead: Not possible to mark read in conversation for Adhoc calls`),u=s.timestamp,l=t.Un`TRUE`;else{let n=fd(e,s);if(n==null)return V.warn(`markAllCallHistoryRead: Conversation not found for call`),[];V.info(`markAllCallHistoryRead: Found conversation ${n}`),u=pd(e,c,n),l=o?t.Un`messages.conversationId IS ${n}`:t.Un`TRUE`}if(u==null)return V.warn(`markAllCallHistoryRead: Message not found for call`),[];let d=JSON.stringify({readStatus:i.rt.Read,seenStatus:i.w.Seen});V.info(`markAllCallHistoryRead: Marking calls before ${u} read`);let f=t.Un`
      RETURNING
        messages.id,
        messages.conversationId,
        messages.readStatus,
        messages.seenStatus,
        messages.expirationStartTimestamp
    `,[p,m]=t.Vn`
      UPDATE messages
      SET
        readStatus = ${td},
        seenStatus = ${rd},
        json = json_patch(json, ${d})
      WHERE messages.type IS 'call-history'
        AND ${l}
        AND messages.seenStatus IS ${nd}
        AND messages.received_at <= ${u}
      ${f}
    `,h=e.prepare(p).all(m),[g,_]=t.Vn`
      UPDATE messages
      SET
        expirationStartTimestamp = ${r}
      WHERE messages.type IS 'call-history'
        AND ${l}
        AND messages.seenStatus IS ${rd}
        AND messages.received_at <= ${u}
        AND hasExpireTimer IS 1
        AND expirationStartTimestamp IS NULL
        AND messages.callId NOT IN (${t.Gn(Array.from(a))})
      ${f}
    `,v=e.prepare(g).all(_),y=new Set,b=[];for(let e of v)y.add(e.id),b.push(e);for(let e of h)y.has(e.id)||b.push(e);return b})()}function gd(e,t,n,r){return hd(e,t,n,r,!0)}function _d(e,n,r,a){return e.transaction(()=>{let{limit:o,offset:s}=a,{status:c,conversationIds:l,callLinkRoomIds:u}=r,d=l!=null||u!=null;if(d){let[n]=t.Vn`
        CREATE TEMP TABLE temp_callHistory_filtered_peers (
          conversationId TEXT,
          serviceId TEXT,
          groupId TEXT,
          callLinkRoomId TEXT
        );
      `;e.exec(n),l!=null&&(t.ca(l.length>0,`can't filter by empty array`),t.Cn(e,l,(n,r)=>{let[i,a]=t.Vn`
            INSERT INTO temp_callHistory_filtered_peers
              (conversationId, serviceId, groupId)
            SELECT id, serviceId, groupId
            FROM conversations
            WHERE conversations.id IN (${t.Gn(n.map(e=>t.Un`${e}`))});
          `;e.prepare(i,{persistent:r}).run(a)})),u!=null&&(t.ca(u.length>0,`can't filter by empty array`),t.Cn(e,u,(n,r)=>{let[i,a]=t.Vn`
            INSERT INTO temp_callHistory_filtered_peers
              (callLinkRoomId)
            VALUES ${t.Gn(n.map(e=>t.Un`(${e})`))};
          `;e.prepare(i,{persistent:r}).run(a)}))}let f=d?t.Un`
          INNER JOIN temp_callHistory_filtered_peers ON (
            temp_callHistory_filtered_peers.conversationId IS c.peerId
            OR temp_callHistory_filtered_peers.serviceId IS c.peerId
            OR temp_callHistory_filtered_peers.groupId IS c.peerId
            OR temp_callHistory_filtered_peers.callLinkRoomId IS c.peerId
          )
        `:t.Un``,p=c===i.ft.All?t.Un`status IS NOT ${id}`:t.Un`
            direction IS ${od} AND
            status IS ${Y} AND status IS NOT ${id}
          `,m=o>0?t.Un`LIMIT ${o} OFFSET ${s}`:t.Un``,[h,g]=t.Vn`
      SELECT
        ${n?t.Un`COUNT(*) OVER() AS count`:t.Un`peerId, ringerId, mode, type, direction, status, timestamp, possibleChildren, inPeriod`}
      FROM (
        -- 1. 'callAndGroupInfo': This section collects metadata to determine the
        -- parent and children of each call. We can identify the real parents of calls
        -- within the query, but we need to build the children at runtime.
        WITH callAndGroupInfo AS (
          SELECT
            *,
            -- 1a. 'possibleParent': This identifies the first call that _could_ be
            -- considered the current call's parent. Note: The 'possibleParent' is not
            -- necessarily the true parent if there is another call between them that
            -- isn't a part of the group.
            (
              SELECT callId
              FROM callsHistory
              WHERE
                callsHistory.direction IS c.direction
                AND callsHistory.type IS c.type
                AND callsHistory.peerId IS c.peerId
                AND (callsHistory.timestamp - ${cd}) <= c.timestamp
                AND callsHistory.timestamp >= c.timestamp
                -- Tracking Android & Desktop separately to make the queries easier to compare
                -- Android Constraints:
                AND (
                  (callsHistory.status IS c.status AND callsHistory.status IS ${Y}) OR
                  (callsHistory.status IS NOT ${Y} AND c.status IS NOT ${Y})
                )
                -- Desktop Constraints:
                AND callsHistory.status IS c.status
                AND ${p}
              ORDER BY timestamp DESC
            ) as possibleParent,
            -- 1b. 'possibleChildren': This identifies all possible calls that can
            -- be grouped with the current call. Note: This current call is not
            -- necessarily the parent, and not all possible children will end up as
            -- children as they might have another parent
            (
              SELECT JSON_GROUP_ARRAY(
                JSON_OBJECT(
                  'callId', callsHistory.callId,
                  'timestamp', callsHistory.timestamp
                )
              )
              FROM callsHistory
              WHERE
                callsHistory.direction IS c.direction
                AND callsHistory.type IS c.type
                AND callsHistory.peerId IS c.peerId
                AND (c.timestamp - ${cd}) <= callsHistory.timestamp
                AND c.timestamp >= callsHistory.timestamp
                -- Tracking Android & Desktop separately to make the queries easier to compare
                -- Android Constraints:
                AND (
                  (callsHistory.status IS c.status AND callsHistory.status IS ${Y}) OR
                  (callsHistory.status IS NOT ${Y} AND c.status IS NOT ${Y})
                )
                -- Desktop Constraints:
                AND callsHistory.status IS c.status
                AND ${p}
              ORDER BY callsHistory.timestamp DESC
            ) as possibleChildren,

            -- 1c. 'inPeriod': This identifies all calls in a time period after the
            -- current call. They may or may not be a part of the group.
            (
              SELECT GROUP_CONCAT(callId)
              FROM callsHistory
              WHERE
                (c.timestamp - ${cd}) <= callsHistory.timestamp
                AND c.timestamp >= callsHistory.timestamp
                AND ${p}
            ) AS inPeriod
          FROM callsHistory AS c
          ${f}
          WHERE
            ${p}
          ORDER BY timestamp DESC
        )
        -- 2. 'isParent': We need to identify the true parent of the group in cases
        -- where the previous call is not a part of the group.
        SELECT
          *,
          CASE
            WHEN LAG (possibleParent, 1, 0) OVER (
              -- Note: This is an optimization assuming that we've already got 'timestamp DESC' ordering
              -- from the query above. If we find that ordering isn't always correct, we can uncomment this:
              -- ORDER BY timestamp DESC
            ) != possibleParent THEN callId
            ELSE possibleParent
          END AS parent
        FROM callAndGroupInfo
      ) AS parentCallAndGroupInfo
      WHERE parent = parentCallAndGroupInfo.callId
      GROUP BY
        CASE
          -- By spec, limit adhoc call history to the most recent call
          WHEN mode IS ${sd} THEN peerId
          ELSE callId
        END
      ORDER BY parentCallAndGroupInfo.timestamp DESC
      ${m};
    `,_=n?e.prepare(h,{pluck:!0}).get(g):e.prepare(h).all(g);if(d){let[n]=t.Vn`
        DROP TABLE temp_callHistory_filtered_peers;
      `;e.exec(n)}return _})()}const vd=t.Oo().int().nonnegative();function yd(e,n){let r=_d(vc(e,`only temp table use`),!0,n,{limit:0,offset:0});return r==null?0:t.Fa(vd,r)}const bd=t.yo(i.Dt.omit({children:!0}).extend({possibleChildren:t.Mo(),inPeriod:t.Mo()})),xd=t.yo(i.Et);function Sd(e,n,r){let a=t.Fa(bd,_d(vc(e,`only temp table use`),!1,n,r)),o=new Set;return a.map(e=>({...e,possibleChildren:t.Fa(xd,JSON.parse(e.possibleChildren)),inPeriod:new Set(e.inPeriod.split(`,`))})).reverse().map(e=>{let{possibleChildren:n,inPeriod:r,type:a,...s}=e,c=[];for(let e of n)if(!o.has(e.callId)&&r.has(e.callId)&&(c.push(e),o.add(e.callId),a===i.gt.Adhoc))break;return t.Pa(i.Dt,{...s,type:a,children:c})}).reverse()}function Cd(e,n){let[r,i]=t.Vn`
    INSERT OR REPLACE INTO callsHistory (
      callId,
      peerId,
      ringerId,
      startedById,
      mode,
      type,
      direction,
      status,
      timestamp,
      endedTimestamp
    ) VALUES (
      ${n.callId},
      ${n.peerId},
      ${n.ringerId},
      ${n.startedById},
      ${n.mode},
      ${n.type},
      ${n.direction},
      ${n.status},
      ${n.timestamp},
      ${n.endedTimestamp}
    );
  `;e.prepare(r).run(i)}function wd(e,t,n){return e.prepare(`
      SELECT EXISTS(
        SELECT 1 FROM messages
        WHERE conversationId = $conversationId
        AND type = 'call-history'
        AND json_extract(json, '$.callHistoryDetails.callMode') = 'Group'
        AND json_extract(json, '$.callHistoryDetails.eraId') = $eraId
      );
      `,{pluck:!0}).get({conversationId:t,eraId:n})===1}function Td(e,n,r){let[i,a]=t.Vn`
    SELECT messages.callId FROM messages
    INNER JOIN callsHistory ON callsHistory.callId = messages.callId
    WHERE messages.conversationId = ${n}
      AND messages.type IS 'call-history'
      AND messages.seenStatus IS ${nd}
      AND callsHistory.direction IS ${od}
      AND messages.received_at <= ${r}
    ORDER BY messages.received_at DESC, messages.sent_at DESC
    LIMIT 1
  `;return e.prepare(i,{pluck:!0}).get(a)??null}function Ed(e,n){return e.transaction(()=>{let r,i,a;{let[i,a]=t.Vn`
        SELECT EXISTS(
          SELECT 1 FROM message_attachments
          INDEXED BY message_attachments_getOlderMedia
          WHERE
            conversationId IS ${n} AND
            editHistoryIndex IS -1 AND
            attachmentType IS 'attachment' AND
            messageType IN ('incoming', 'outgoing') AND
            isViewOnce IS NOT 1 AND
            contentType IS NOT NULL AND
            contentType IS NOT '' AND
            contentType IS NOT 'text/x-signal-plain'
        );
      `;r=e.prepare(i,{pluck:!0}).get(a)===1}{let[r,a]=t.Vn`
        SELECT EXISTS(
          SELECT 1 FROM messages
          INDEXED BY messages_hasPreviews
          WHERE
            conversationId IS ${n} AND
            type IN ('incoming', 'outgoing') AND
            isViewOnce IS NOT 1 AND
            hasPreviews IS 1
        );
      `;i=e.prepare(r,{pluck:!0}).get(a)===1}{let[r,i]=t.Vn`
        SELECT EXISTS(
          SELECT 1 FROM messages
          INDEXED BY messages_hasContacts
          WHERE
            conversationId IS ${n} AND
            type IN ('incoming', 'outgoing') AND
            isViewOnce IS NOT 1 AND
            hasContacts IS 1
        );
      `;a=e.prepare(r,{pluck:!0}).get(i)===1}return r||i||a})()}const{VOICE_MESSAGE:Dd}=t.N.signalservice.AttachmentPointer.Flags;function Od(e,{order:r,conversationId:i,limit:a,messageId:o,receivedAt:s,sentAt:c,size:l,type:u}){let d,f,p;if(r===`older`){let e=s??Number.MAX_VALUE,n=c??Number.MAX_VALUE;d=t.Un`message_attachments_getOlderMedia`,f={first:t.Un`
        message_attachments.receivedAt = ${e}
        AND
        message_attachments.sentAt < ${n}
      `,second:t.Un`message_attachments.receivedAt < ${e}`},p=t.Un`
      message_attachments.receivedAt DESC,
      message_attachments.sentAt DESC
    `}else if(r===`newer`){let e=s??Number.MIN_VALUE,n=c??Number.MIN_VALUE;d=t.Un`message_attachments_getOlderMedia`,f={first:t.Un`
        message_attachments.receivedAt = ${e}
        AND
        message_attachments.sentAt > ${n}
      `,second:t.Un`message_attachments.receivedAt > ${e}`},p=t.Un`
      message_attachments.receivedAt ASC,
      message_attachments.sentAt ASC
    `}else if(r===`bigger`){let e=l??Number.MAX_VALUE,n=s??Number.MAX_VALUE,r=c??Number.MAX_VALUE;d=t.Un`message_attachments_sortBiggerMedia`,f={first:t.Un`
        message_attachments.size = ${e}
        AND
        message_attachments.receivedAt = ${n}
        AND
        message_attachments.sentAt < ${r}
      `,second:t.Un`
        message_attachments.size = ${e}
        AND
        message_attachments.receivedAt < ${n}
      `,third:t.Un`
        message_attachments.size < ${e}
      `},p=t.Un`
      message_attachments.size DESC,
      message_attachments.receivedAt DESC,
      message_attachments.sentAt DESC
    `}else throw n.p(r);let m;if(u===`media`)m=t.Un`
      message_attachments.flags IS NOT ${Dd} AND
      (
        message_attachments.contentType LIKE 'image/%' OR
        message_attachments.contentType LIKE 'video/%'
      )
    `;else if(u===`audio`)m=t.Un`
      message_attachments.flags IS ${Dd} OR
      message_attachments.contentType LIKE 'audio/%'
    `;else if(u===`documents`)m=t.Un`
      message_attachments.flags IS NOT ${Dd} AND
      message_attachments.contentType IS NOT 'text/x-signal-plain' AND
      message_attachments.contentType NOT LIKE 'audio/%' AND
      message_attachments.contentType NOT LIKE 'image/%' AND
      message_attachments.contentType NOT LIKE 'video/%'
    `;else throw n.p(u);let h=e=>t.Un`
    SELECT
      message_attachments.*,
      messages.json -> '$.sendStateByConversationId' AS messageSendState,
      messages.json -> '$.errors' AS messageErrors,
      messages.isErased AS messageIsErased,
      messages.readStatus AS messageReadStatus,
      messages.source AS messageSource,
      messages.sourceServiceId AS messageSourceServiceId
    FROM message_attachments
    INDEXED BY ${d}
    INNER JOIN messages ON
      messages.id = message_attachments.messageId
    WHERE
      message_attachments.conversationId IS ${i} AND
      message_attachments.editHistoryIndex IS -1 AND
      message_attachments.attachmentType IS 'attachment' AND
      (
        ${e}
      ) AND
      (${m}) AND
      message_attachments.isViewOnce IS NOT 1 AND
      message_attachments.messageType IN ('incoming', 'outgoing') AND
      (${o??null} IS NULL OR message_attachments.messageId IS NOT ${o??null})
      ORDER BY ${p}
      LIMIT ${a}
  `,g;if(r===`older`||r===`newer`)g=t.Vn`
      SELECT first.* FROM (${h(f.first)}) as first
      UNION ALL
      SELECT second.* FROM (${h(f.second)}) as second
    `;else if(r===`bigger`)t.ca(f.third!=null,`file size filter is required`),g=t.Vn`
      SELECT first.* FROM (${h(f.first)}) as first
      UNION ALL
      SELECT second.* FROM (${h(f.second)}) as second
      UNION ALL
      SELECT third.* FROM (${h(f.third)}) as third
    `;else throw n.p(r);let[_,v]=g;return e.prepare(_).all(v).map(e=>{let{orderInMessage:t,messageType:n,messageSource:r,messageSourceServiceId:a,messageSendState:o,messageErrors:s,messageIsErased:c,messageReadStatus:l,sentAt:u,receivedAt:d,receivedAtMs:f}=e;return{type:`mediaItem`,message:{id:e.messageId,type:n,source:r??void 0,sourceServiceId:a??void 0,conversationId:i,receivedAt:d,receivedAtMs:f??void 0,sentAt:u,sendStateByConversationId:o==null?void 0:JSON.parse(o),errors:s==null?void 0:JSON.parse(s),isErased:c===1,readStatus:l??void 0},index:t,attachment:P(e)}})}function kd(e,{conversationId:r,limit:i,messageId:a,receivedAt:o=Number.MAX_VALUE,sentAt:s=Number.MAX_VALUE,type:c}){let l={first:t.Un`received_at = ${o} AND sent_at < ${s}`,second:t.Un`received_at < ${o}`},u,d;if(c===`links`)u=t.Un`messages_hasPreviews`,d=t.Un`hasPreviews IS 1`;else if(c===`contacts`)u=t.Un`messages_hasContacts`,d=t.Un`hasContacts IS 1`;else throw n.p(c);let f=e=>t.Un`
    SELECT ${t.vn}
    FROM messages
    INDEXED BY ${u}
    WHERE
      conversationId IS ${r} AND
      (${d}) AND
      isViewOnce IS NOT 1 AND
      type IN ('incoming', 'outgoing') AND
      (${a??null} IS NULL OR id IS NOT ${a??null})
      AND (${e})
      ORDER BY received_at DESC, sent_at DESC
      LIMIT ${i}
  `,[p,m]=t.Vn`
    SELECT first.* FROM (${f(l.first)}) as first
    UNION ALL
    SELECT second.* FROM (${f(l.second)}) as second
  `;return N(e,e.prepare(p).all(m)).map(e=>{let i={id:e.id,type:e.type,conversationId:r,source:e.source,sourceServiceId:e.sourceServiceId,receivedAt:e.received_at,receivedAtMs:e.received_at_ms??void 0,sentAt:e.sent_at,errors:t.L(e.errors),sendStateByConversationId:e.sendStateByConversationId,readStatus:e.readStatus,isErased:!!e.isErased};if(c===`links`){let n=e.preview?.[0];return t.ca(n,`getSortedNonAttachmentMedia: got message without preview ${e.id}`),{type:`link`,message:i,preview:n}}if(c===`contacts`){let n=e.contact?.[0];return t.ca(n,`getSortedNonAttachmentMedia: got message without contact ${e.id}`),{type:`contact`,message:i,contact:n}}throw n.p(c)})}function Ad(e,t){return e.transaction(()=>{let n=Od(e,{...t,order:`older`,type:`documents`}),r=kd(e,{...t,type:`contacts`});return h.default.orderBy(n.concat(r),[e=>e.message.receivedAt,e=>e.message.sentAt],[`desc`,`desc`]).slice(0,t.limit)})()}function jd(e,n){t.Cn(e,n,(n,r)=>{let[a,o]=t.Vn`
      UPDATE callsHistory
      SET status = ${t.Hn(i.yt.Missed)}
      WHERE callId IN (${t.Gn(n)})
    `;return e.prepare(a,{persistent:r}).run(o)})}function Md(e,t){return e.transaction(()=>jd(e,t))()}function Nd(e){return e.transaction(()=>{let[n,r]=t.Vn`
      SELECT callId, peerId FROM callsHistory
      WHERE
        type = ${t.Hn(i.gt.Group)} AND
        status = ${t.Hn(i.yt.Ringing)}
      ORDER BY timestamp DESC
    `,a=e.prepare(n).all(r),o=new Set,[s,c]=ec(a,e=>o.size>=10||o.has(e.peerId)?!1:(o.add(e.peerId),!0));return jd(e,c.map(e=>e.callId)),s})()}function Pd(e,t,n){let r=1e3,i=e.prepare(`
    SELECT
      rowid,
      json -> '$.sendStateByConversationId' AS sendStateJson,
      json -> '$.editHistory' AS editHistoryJson
    FROM messages
    WHERE conversationId IS $obsoleteId
    ORDER BY rowid
    LIMIT $pageSize OFFSET $offset`),a=e.prepare(`
    UPDATE messages
    SET
      conversationId = $currentId,
      json = json_patch(json, $patch)
    WHERE
      rowid IS $rowid
  `);e.transaction(()=>{for(let e=0;;e+=r){let o=i.all({obsoleteId:t,pageSize:r,offset:e});for(let{rowid:e,sendStateJson:r,editHistoryJson:i}of o){let o=JSON.parse(i||`[]`),s=JSON.parse(r||`{}`),c={conversationId:n,sendStateByConversationId:{[t]:null,[n]:s[t]},editHistory:o.map(({sendStateByConversationId:e,...r})=>{let i=e?.[t];return i?{...r,sendStateByConversationId:{...e,[t]:void 0,[n]:i}}:r})};a.run({rowid:e,patch:JSON.stringify(c),currentId:n})}if(o.length<r)break}})()}function Fd(e,n){return e.transaction(()=>{let[r,i]=t.Vn`
      SELECT ${t.vn}
      FROM edited_messages
      INNER JOIN messages ON
        messages.id = edited_messages.messageId
      WHERE edited_messages.sentAt = ${n}
      UNION
      SELECT ${t.vn}
      FROM messages
      WHERE sent_at = ${n}
      ORDER BY messages.received_at DESC, messages.sent_at DESC;
    `;return N(e,e.prepare(r).all(i))})()}function Id(e){return e.transaction(()=>{let n=Date.now();return N(e,e.prepare(`
      SELECT ${t._n.join(`, `)}, expiresAt
      FROM messages
      WHERE
        expiresAt <= $now
      ORDER BY expiresAt ASC;
      `).all({now:n}))})()}function Ld(e){return e.transaction(()=>N(e,e.prepare(`
      SELECT ${t._n.join(`, `)} FROM messages
      INDEXED BY messages_unexpectedly_missing_expiration_start_timestamp
      WHERE
        expireTimer > 0 AND
        expirationStartTimestamp IS NULL AND (
          readStatus = ${i.rt.Read} OR
          readStatus = ${i.rt.Viewed} OR
          readStatus IS NULL
        )
      `).all()))()}function Rd(e){let t=e.prepare(`
      SELECT MIN(expiresAt)
      FROM messages;
      `,{pluck:!0}).get();if(!(t!=null&&t>=2**53-1))return t||void 0}function zd(e){return e.transaction(()=>{let n=e.prepare(`
      SELECT ${t._n.join(`, `)} FROM messages
      WHERE
        -- we want this query to use the messages_view_once index rather than received_at
        likelihood(isViewOnce = 1, 0.01)
        AND (isErased IS NULL OR isErased != 1)
      ORDER BY received_at ASC, sent_at ASC
      LIMIT 1;
      `).get();if(!n)return;let r=M(e,n).received_at_ms;return i.Cr(r)?r:void 0})()}function Bd(e,n){return e.transaction(()=>N(e,e.prepare(`
      SELECT ${t._n.join(`, `)}
      FROM messages
      WHERE
        isViewOnce = 1
        AND (isErased IS NULL OR isErased != 1)
        AND (
          IFNULL(received_at_ms, 0) <= $maxTimestamp
        )
      `).all({maxTimestamp:n})))()}function Vd(e,t){let{id:n,timestamp:r,receivedAtDate:i,receivedAtCounter:a,attempts:o,type:s,isEncrypted:c,content:l,messageAgeSec:u,source:d,sourceServiceId:f,sourceDevice:p,destinationServiceId:m,updatedPni:h,serverGuid:g,serverTimestamp:_,urgent:v,story:y,reportingToken:b,groupId:x}=t;if(!n)throw Error(`saveUnprocessed: id was falsey`);return e.prepare(`
    INSERT OR REPLACE INTO unprocessed (
      id,
      timestamp,
      receivedAtCounter,
      receivedAtDate,
      attempts,
      type,
      isEncrypted,
      content,

      messageAgeSec,
      source,
      sourceServiceId,
      sourceDevice,
      destinationServiceId,
      updatedPni,
      serverGuid,
      serverTimestamp,
      urgent,
      story,
      reportingToken,
      groupId
    ) values (
      $id,
      $timestamp,
      $receivedAtCounter,
      $receivedAtDate,
      $attempts,
      $type,
      $isEncrypted,
      $content,

      $messageAgeSec,
      $source,
      $sourceServiceId,
      $sourceDevice,
      $destinationServiceId,
      $updatedPni,
      $serverGuid,
      $serverTimestamp,
      $urgent,
      $story,
      $reportingToken,
      $groupId
    );
    `).run({id:n,timestamp:r,receivedAtCounter:a,receivedAtDate:i,attempts:o,type:s,isEncrypted:+!!c,content:l,messageAgeSec:u,source:d||null,sourceServiceId:f||null,sourceDevice:p||null,destinationServiceId:m,updatedPni:h||null,serverGuid:g,serverTimestamp:_,urgent:v||!qs(v)?1:0,story:+!!y,reportingToken:b||null,groupId:x||null}),n}function Hd(e){return t.An(e,`unprocessed`)}function Ud(e){return e.transaction(()=>{let{changes:n}=e.prepare(`DELETE FROM unprocessed WHERE receivedAtDate < $messageQueueCutoff`).run({messageQueueCutoff:Date.now()-45*t.sr});n!==0&&V.warn(`getAllUnprocessedAndIncrementAttempts: deleting ${n} old unprocessed envelopes`);let{changes:r}=e.prepare(`
          DELETE FROM unprocessed
          WHERE attempts >= $MAX_UNPROCESSED_ATTEMPTS
        `).run({MAX_UNPROCESSED_ATTEMPTS:10});return r!==0&&V.warn(`getAllUnprocessedAndIncrementAttempts: deleting ${r} invalid unprocessed envelopes`),e.prepare(`
      SELECT id
      FROM unprocessed
      ORDER BY receivedAtCounter ASC
    `,{pluck:!0}).all()})()}function Wd(e,n){return V.info(`getUnprocessedByIdsAndIncrementAttempts`,{totalIds:n.length}),t.Cn(e,n,(t,n)=>e.prepare(`
          UPDATE unprocessed
          SET attempts = attempts + 1
          WHERE id IN (${t.map(()=>`?`).join(`, `)})
        `,{persistent:n}).run(t)),t.Cn(e,n,(t,n)=>e.prepare(`
          SELECT *
          FROM unprocessed
          WHERE id IN (${t.map(()=>`?`).join(`, `)})
          ORDER BY receivedAtCounter ASC;
        `,{persistent:n}).all(t).map(e=>({...e,urgent:z(e.urgent)?!!e.urgent:!0,story:!!e.story,isEncrypted:!!e.isEncrypted})))}function Gd(e,t,n){e.prepare(`
    DELETE FROM unprocessed
    WHERE id IN ( ${t.map(()=>`?`).join(`, `)} );
    `,{persistent:n}).run(t)}function Kd(e,n){if(!Array.isArray(n)){e.prepare(`DELETE FROM unprocessed WHERE id = $id;`).run({id:n});return}n.length&&t.Cn(e,n,(t,n)=>Gd(e,t,n))}function qd(e){e.prepare(`DELETE FROM unprocessed;`).run()}function Jd(e,n){let[r,i]=t.Vn`
    SELECT * FROM attachment_downloads
    WHERE
      messageId = ${n.messageId}
    AND
      attachmentType = ${n.attachmentType}
    AND
      attachmentSignature = ${n.attachmentSignature};
  `,a=e.prepare(r).get(i);if(a===void 0)return;let{attachmentJson:o,...s}=a;return t.Fa(t.dn,{...s,active:!!a.active,attachment:JSON.parse(o),ciphertextSize:a.ciphertextSize||0})}function Yd(e){let[n,r]=t.Vn`
    DELETE FROM attachment_downloads
    WHERE
      source = ${t.hn.BACKUP_IMPORT_WITH_MEDIA}
    OR
      source = ${t.hn.BACKUP_IMPORT_NO_MEDIA};`;e.prepare(n).run(r)}function Xd(e){let[n,r]=t.Vn`
    INSERT OR REPLACE INTO attachment_downloads_backup_stats
      (id, totalBytes, completedBytes)
    VALUES
      (0,0,0);
  `;e.prepare(n).run(r)}function Zd(e){let[n,r]=t.Vn`
    SELECT totalBytes, completedBytes FROM attachment_downloads_backup_stats
    WHERE id = 0;
  `;return e.prepare(n).get(r)??{totalBytes:0,completedBytes:0}}function Qd(e,{limit:n,sources:r,prioritizeMessageIds:i,timestamp:a=Date.now(),maxLastAttemptForPrioritizedMessages:o}){let s=[],c=r?t.Un`
      source IN (${t.Gn(r)})
    `:t.Un`
      TRUE
    `;if(i?.length){let[r,l]=t.Vn`
      SELECT * FROM attachment_downloads
      -- very few rows will match messageIds, so in this case we want to optimize
      -- the WHERE clause rather than the ORDER BY
      INDEXED BY attachment_downloads_active_messageId
      WHERE
        active = 0
      AND
        -- for priority messages, we want to retry based on the last attempt, rather than retryAfter
        (lastAttemptTimestamp is NULL OR lastAttemptTimestamp <= ${o??a-36e5})
      AND
        messageId IN (${t.Gn(i)})
      AND
        ${c}
      -- for priority messages, let's load them oldest first; this helps, e.g. for stories where we
      -- want the oldest one first
      ORDER BY receivedAt ASC
      LIMIT ${n}
    `;s=e.prepare(r).all(l)}let l=n-s.length,u=[];if(l>0){let[n,r]=t.Vn`
      SELECT * FROM attachment_downloads
      WHERE
        active = 0
      AND
        (retryAfter is NULL OR retryAfter <= ${a})
      AND
        ${c}
      ORDER BY receivedAt DESC
      LIMIT ${l}
    `;u=e.prepare(n).all(r)}let d=s.concat(u);try{return d.map(n=>{try{return t.Fa(t.dn,{...n,active:!!n.active,attachment:t.In(n.attachmentJson)})}catch(t){throw V.error(`getNextAttachmentDownloadJobs: Error with job for message ${n.messageId}, deleting.`),rf(e,n),Error(t)}})}catch(t){if(`message`in t&&t.message===`jsonToObject or SchemaParse error`)return Qd(e,{limit:n,prioritizeMessageIds:i,timestamp:a,maxLastAttemptForPrioritizedMessages:o});throw t}}function $d(e,t){let n=[];if(e.transaction(()=>{for(let r of t)try{ef(e,r)}catch(e){n.push(e)}})(),n.length!==0)throw n.length===1?n[0]:AggregateError(n,`Multiple errors while saving attachment download jobs:\n ${n.map(e=>e.message).join(`
`)}`)}function ef(e,n){return e.transaction(()=>{let[r,i]=t.Vn`
      SELECT EXISTS(
        SELECT 1 FROM messages
        WHERE messages.id = ${n.messageId}
      );
    `;if(e.prepare(r,{pluck:!0}).get(i)!==1){V.warn(`saveAttachmentDownloadJob: message does not exist, bailing`);return}let a={messageId:n.messageId,attachmentType:n.attachmentType,attachmentSignature:n.attachmentSignature,receivedAt:n.receivedAt,sentAt:n.sentAt,contentType:n.contentType,size:n.size,active:+!!n.active,attempts:n.attempts,retryAfter:n.retryAfter,lastAttemptTimestamp:n.lastAttemptTimestamp,attachmentJson:t.Ln(n.attachment),ciphertextSize:n.ciphertextSize,originalSource:n.originalSource,source:n.source};e.prepare(`
      INSERT INTO attachment_downloads
        (${nc.join(`, `)})
      VALUES
        (${nc.map(e=>`$${e}`).join(`, `)})
      ON CONFLICT DO UPDATE SET
          -- preserve originalSource
          ${nc.filter(e=>e!==`originalSource`).map(e=>`${e} = $${e}`).join(`, `)}
    `).run(a)})()}function tf(e){e.prepare(`
    UPDATE attachment_downloads
    SET active = 0
    WHERE active != 0;
    `).run()}function nf(e){e.prepare(`
    UPDATE attachment_downloads
    SET retryAfter = NULL
    WHERE originalSource = 'backup_import'
    `).run()}function rf(e,n){let[r,i]=t.Vn`
    DELETE FROM attachment_downloads
    WHERE
      messageId = ${n.messageId}
    AND
      attachmentType = ${n.attachmentType}
    AND
      attachmentSignature = ${n.attachmentSignature};
  `;e.prepare(r).run(i)}function af(e,n){let[r,i]=t.Vn`
    DELETE FROM attachment_downloads
    WHERE messageId = ${n}
  `;e.prepare(r).run(i)}function of(e){e.prepare(`DELETE FROM attachment_backup_jobs;`).run()}function sf(e){e.prepare(`
    UPDATE attachment_backup_jobs
    SET active = 0;
    `).run()}function cf(e,n){let[r,i]=t.Vn`
    INSERT OR REPLACE INTO attachment_backup_jobs (
      active,
      attempts,
      data,
      lastAttemptTimestamp,
      mediaName,
      receivedAt,
      retryAfter,
      type
    ) VALUES (
      ${+!!n.active},
      ${n.attempts},
      ${t.Ln(n.data)},
      ${n.lastAttemptTimestamp},
      ${n.mediaName},
      ${n.receivedAt},
      ${n.retryAfter},
      ${n.type}
    );
  `;e.prepare(r).run(i)}function lf(e,{limit:n,timestamp:r=Date.now()}){let[i,a]=t.Vn`
    SELECT * FROM attachment_backup_jobs
    WHERE
      active = 0
    AND
      (retryAfter is NULL OR retryAfter <= ${r})
    ORDER BY
      -- type is "standard" or "thumbnail"; we prefer "standard" jobs
      type ASC, receivedAt DESC
    LIMIT ${n}
  `;return e.prepare(i).all(a).map(n=>{let r=t.za(ba,{...n,active:!!n.active,data:t.In(n.data)});if(!r.success){let i=t.no(n.mediaName);return V.error(`getNextAttachmentBackupJobs: invalid data, removing. mediaName: ${i}`,t.co(r.error)),uf(e,{mediaName:n.mediaName}),null}return r.data}).filter(t.Va)}function uf(e,n){let[r,i]=t.Vn`
    DELETE FROM attachment_backup_jobs
    WHERE
      mediaName = ${n.mediaName};
  `;e.prepare(r).run(i)}function df(e){e.prepare(`DELETE FROM backup_cdn_object_metadata;`).run()}function ff(e,n){e.transaction(()=>{for(let r of n){let{mediaId:n,cdnNumber:i,sizeOnBackupCdn:a}=r,[o,s]=t.Vn`
        INSERT OR REPLACE INTO backup_cdn_object_metadata
        (
          mediaId,
          cdnNumber,
          sizeOnBackupCdn
        ) VALUES (
          ${n},
          ${i},
          ${a}
        );
      `;e.prepare(o).run(s)}})()}function pf(e,n){let[r,i]=t.Vn`
    SELECT * FROM backup_cdn_object_metadata
    WHERE mediaId = ${n}
  `;return e.prepare(r).get(i)}function mf(e,t){let{attemptedStatus:n,author:r,coverStickerId:i,createdAt:a,downloadAttempts:o,id:s,installedAt:c,key:l,lastUsed:u,status:d,stickerCount:f,title:p}=t;if(!s)throw Error(`createOrUpdateStickerPack: Provided data did not have a truthy id`);let m=e.prepare(`
      SELECT id
      FROM sticker_packs
      WHERE id = $id;
      `).get({id:s}),h={attemptedStatus:n??null,author:r,coverStickerId:i,createdAt:a||Date.now(),downloadAttempts:o||1,id:s,installedAt:c??null,key:l,lastUsed:u||null,status:d,stickerCount:f,title:p};if(m){e.prepare(`
      UPDATE sticker_packs SET
        attemptedStatus = $attemptedStatus,
        author = $author,
        coverStickerId = $coverStickerId,
        createdAt = $createdAt,
        downloadAttempts = $downloadAttempts,
        installedAt = $installedAt,
        key = $key,
        lastUsed = $lastUsed,
        status = $status,
        stickerCount = $stickerCount,
        title = $title
      WHERE id = $id;
      `).run(h);return}let{position:g}=t;z(g)||(g=e.prepare(`
    SELECT IFNULL(MAX(position) + 1, 0)
    FROM sticker_packs
    `,{pluck:!0}).get()),e.prepare(`
    INSERT INTO sticker_packs (
      attemptedStatus,
      author,
      coverStickerId,
      createdAt,
      downloadAttempts,
      id,
      installedAt,
      key,
      lastUsed,
      status,
      stickerCount,
      title,
      position
    ) values (
      $attemptedStatus,
      $author,
      $coverStickerId,
      $createdAt,
      $downloadAttempts,
      $id,
      $installedAt,
      $key,
      $lastUsed,
      $status,
      $stickerCount,
      $title,
      $position
    )
    `).run({...h,position:g??0})}function hf(e,t){e.transaction(()=>{for(let n of t)mf(e,n)})()}function gf(e,n,r,i){let a=i&&i.timestamp||Date.now(),o=r===`installed`?a:null,s=i?.position;return e.transaction(()=>{let[i,a]=t.Vn`
      SELECT status FROM sticker_packs WHERE id IS ${n};
    `,c=e.prepare(i,{pluck:!0}).get(a)??null;return s==null?e.prepare(`
        UPDATE sticker_packs
        SET
          status = $status,
          installedAt = $installedAt
        WHERE id = $id;
        `).run({id:n,status:r,installedAt:o}):e.prepare(`
        UPDATE sticker_packs
        SET
          status = $status,
          installedAt = $installedAt,
          position = $position
        WHERE id = $id;
        `).run({id:n,status:r,installedAt:o,position:s}),c})()}function _f(e,{id:t,storageID:n,storageVersion:r,storageUnknownFields:i,storageNeedsSync:a,uninstalledAt:o,position:s}){o?e.prepare(`
      UPDATE uninstalled_sticker_packs
      SET
        storageID = $storageID,
        storageVersion = $storageVersion,
        storageUnknownFields = $storageUnknownFields,
        storageNeedsSync = $storageNeedsSync
      WHERE id = $id;
      `).run({id:t,storageID:n??null,storageVersion:r??null,storageUnknownFields:i??null,storageNeedsSync:+!!a}):e.prepare(`
      UPDATE sticker_packs
      SET
        storageID = $storageID,
        storageVersion = $storageVersion,
        storageUnknownFields = $storageUnknownFields,
        storageNeedsSync = $storageNeedsSync,
        position = $position
      WHERE id = $id;
      `).run({id:t,storageID:n??null,storageVersion:r??null,storageUnknownFields:i??null,storageNeedsSync:+!!a,position:s||0})}function vf(e,n){return e.transaction(()=>{for(let r of n){let[n,i]=t.Vn`
        UPDATE sticker_packs
        SET
          position = ${r.position},
          storageNeedsSync = 1
        WHERE id = ${r.id}
      `;e.prepare(n).run(i)}})()}function yf(e){e.prepare(`
    UPDATE sticker_packs
    SET downloadAttempts = 0
    WHERE status = 'error';
    `).run()}function bf(e,n){let[r,i]=t.Vn`
    UPDATE sticker_packs
    SET downloadAttempts = 0
    WHERE id = ${n}
  `;e.prepare(r).run(i)}function xf(e,t){let{emoji:n,height:r,id:i,isCoverOnly:a,lastUsed:o,packId:s,path:c,width:l,version:u,localKey:d,size:f}=t;if(!z(i))throw Error(`createOrUpdateSticker: Provided data did not have a numeric id`);if(!s)throw Error(`createOrUpdateSticker: Provided data did not have a truthy id`);e.prepare(`
    INSERT OR REPLACE INTO stickers (
      emoji,
      height,
      id,
      isCoverOnly,
      lastUsed,
      packId,
      path,
      width,
      version,
      localKey,
      size
    ) values (
      $emoji,
      $height,
      $id,
      $isCoverOnly,
      $lastUsed,
      $packId,
      $path,
      $width,
      $version,
      $localKey,
      $size
    )
    `).run({emoji:n??null,height:r,id:i,isCoverOnly:+!!a,lastUsed:o||null,packId:s,path:c,width:l,version:u||1,localKey:d||null,size:f||null})}function Sf(e,t){e.transaction(()=>{for(let n of t)xf(e,n)})()}function Cf(e,t,n,r){e.prepare(`
    UPDATE stickers
    SET lastUsed = $lastUsed
    WHERE id = $id AND packId = $packId;
    `).run({id:n,packId:t,lastUsed:r}),e.prepare(`
    UPDATE sticker_packs
    SET lastUsed = $lastUsed
    WHERE id = $id;
    `).run({id:t,lastUsed:r})}function wf(e,{messageId:n,packId:r,stickerId:i,isUnresolved:a}){if(!n)throw Error(`addStickerPackReference: Provided data did not have a truthy messageId`);if(!r)throw Error(`addStickerPackReference: Provided data did not have a truthy packId`);e.transaction(()=>{let[o,s]=t.Vn`
      SELECT EXISTS (
        SELECT 1 FROM sticker_packs WHERE id IS ${r}
      )
    `;if(e.prepare(o,{pluck:!0}).get(s)!==1){V.warn(`addStickerPackReference: did not find referenced pack`);return}let[c,l]=t.Vn`
      INSERT OR REPLACE INTO sticker_references (
        messageId,
        packId,
        stickerId,
        isUnresolved
      ) values (
        ${n},
        ${r},
        ${i},
        ${+!!a}
      )
    `;e.prepare(c).run(l)})()}function Tf(e,{messageId:t,packId:n}){return e.transaction(()=>{if(e.prepare(`
        DELETE FROM sticker_references
        WHERE messageId = $messageId AND packId = $packId;
        `).run({messageId:t,packId:n}),(e.prepare(`
      SELECT count(1) FROM sticker_references
      WHERE packId = $packId;
      `,{pluck:!0}).get({packId:n})??0)>0)return;let r=e.prepare(`
          SELECT status FROM sticker_packs
          WHERE id = $packId;
          `).get({packId:n});if(!r){V.warn(`deleteStickerPackReference: did not find referenced pack`);return}let{status:i}=r;if(i===`installed`)return;let a=e.prepare(`
          SELECT path FROM stickers
          WHERE packId = $packId;
          `).all({packId:n});return e.prepare(`
        DELETE FROM sticker_packs
        WHERE id = $packId;
        `).run({packId:n}),(a||[]).map(e=>e.path)})()}function Ef(e,n){return e.transaction(()=>{let[r,i]=t.Vn`
      UPDATE sticker_references
      SET isUnresolved = 0
      WHERE packId IS ${n} AND isUnresolved IS 1
      RETURNING messageId, stickerId;
    `;return e.prepare(r).all(i).map(({messageId:e,stickerId:t})=>({messageId:e,packId:n,stickerId:t,isUnresolved:!0}))})()}function Df(e,t){if(!t)throw Error(`deleteStickerPack: Provided data did not have a truthy packId`);return e.transaction(()=>{let n=e.prepare(`
          SELECT path FROM stickers
          WHERE packId = $packId;
          `).all({packId:t});return e.prepare(`
        DELETE FROM sticker_packs
        WHERE id = $packId;
        `).run({packId:t}),(n||[]).map(e=>e.path)})()}function Of(e){return t.An(e,`stickers`)}function kf(e){return e.prepare(`
      SELECT * FROM sticker_packs
      ORDER BY position ASC, id ASC
      `).all().map(e=>({...e,storageNeedsSync:e.storageNeedsSync===1,stickers:{},author:String(e.author),title:String(e.title)}))}function Af(e,t){e.prepare(`
      INSERT OR REPLACE INTO uninstalled_sticker_packs
      (
        id, uninstalledAt, storageID, storageVersion, storageUnknownFields,
        storageNeedsSync
      )
      VALUES
      (
        $id, $uninstalledAt, $storageID, $storageVersion, $unknownFields,
        $storageNeedsSync
      )
    `).run({id:t.id,uninstalledAt:t.uninstalledAt,storageID:t.storageID??null,storageVersion:t.storageVersion??null,unknownFields:t.storageUnknownFields??null,storageNeedsSync:+!!t.storageNeedsSync})}function jf(e,t){return e.transaction(()=>{for(let n of t)Af(e,n)})()}function Mf(e,n){let[r,i]=t.Vn`
    DELETE FROM uninstalled_sticker_packs WHERE id IS ${n}
  `;e.prepare(r).run(i)}function Nf(e){return e.prepare(`SELECT * FROM uninstalled_sticker_packs ORDER BY id ASC`).all().map(e=>({...e,storageNeedsSync:e.storageNeedsSync===1}))}function Pf(e){return e.prepare(`
      SELECT *
      FROM sticker_packs
      WHERE
        status IS 'installed' OR
        storageID IS NOT NULL
      ORDER BY id ASC
      `).all().map(e=>({...e,storageNeedsSync:e.storageNeedsSync===1,stickers:{}}))}function Ff(e,t){return e.transaction(()=>{let n=e.prepare(`
        SELECT * FROM uninstalled_sticker_packs
        WHERE id IS $packId
        `).get({packId:t});if(n)return{...n,storageNeedsSync:n.storageNeedsSync===1,key:void 0,position:void 0};let r=e.prepare(`
        SELECT
          id, key, position, storageID, storageVersion, storageUnknownFields
        FROM sticker_packs
        WHERE id IS $packId
        `).get({packId:t});if(r)return{...r,storageNeedsSync:r.storageNeedsSync===1,uninstalledAt:void 0}})()}function If(e,n,r,i){return e.transaction(()=>{Mf(e,n);let a=i??e.prepare(`
          SELECT IFNULL(MAX(position) + 1, 0)
          FROM sticker_packs
          WHERE id != $packId
        `,{pluck:!0}).get({packId:n})??0;if(gf(e,n,`installed`,{position:a,timestamp:r})===`installed`)return{wasPreviouslyUninstalled:!1};let[o,s]=t.Vn`
      UPDATE sticker_packs SET
        storageNeedsSync = 1
      WHERE id IS ${n};
    `;return e.prepare(o).run(s),{wasPreviouslyUninstalled:!0,position:a}})()}function Lf(e,n,r){return e.transaction(()=>{let i=gf(e,n,`downloaded`)===`installed`,[a,o]=t.Vn`
      UPDATE sticker_packs SET
        storageID = NULL,
        storageVersion = NULL,
        storageUnknownFields = NULL,
        storageNeedsSync = 0
      WHERE id = ${n}
    `;return e.prepare(a).run(o),Af(e,{id:n,uninstalledAt:r,storageNeedsSync:i}),i})()}function Rf(e){return(e.prepare(`
      SELECT * FROM stickers
      ORDER BY packId ASC, id ASC
      `).all()||[]).map(e=>As(e))}function zf(e,{limit:t}={}){return(e.prepare(`
      SELECT stickers.* FROM stickers
      JOIN sticker_packs on stickers.packId = sticker_packs.id
      WHERE stickers.lastUsed > 0 AND sticker_packs.status = 'installed'
      ORDER BY stickers.lastUsed DESC
      LIMIT $limit
      `).all({limit:t||24})||[]).map(e=>As(e))}function Bf(e,n){let[r,i]=t.Vn`
    INSERT OR REPLACE INTO recentEmojis (
      emoji,
      lastUsedAt
    ) VALUES (
      ${n},
      ${Date.now()}
    )
  `;e.prepare(r).run(i)}function Vf(e,n){let[r,i]=t.Vn`
    SELECT emoji FROM recentEmojis
    ORDER BY lastUsedAt DESC
    LIMIT ${n}
  `;return e.prepare(r,{pluck:!0}).all(i)}const Hf=t.ko({id:t.Mo(),title:t.Mo(),description:t.Mo(),previewMedia_url:t.Mo(),previewMedia_width:t.Oo().int(),previewMedia_height:t.Oo().int(),attachmentMedia_url:t.Mo(),attachmentMedia_width:t.Oo().int(),attachmentMedia_height:t.Oo().int(),lastUsedAt:t.Oo().int()});function Uf(e,n){let[r,i]=t.Vn`
    SELECT * FROM recentGifs
    ORDER BY lastUsedAt DESC
    LIMIT ${n}
  `;return e.prepare(r).all(i).map(e=>{let n=t.Fa(Hf,e);return{id:n.id,title:n.title,description:n.description,previewMedia:{url:n.previewMedia_url,width:n.previewMedia_width,height:n.previewMedia_height},attachmentMedia:{url:n.attachmentMedia_url,width:n.attachmentMedia_width,height:n.attachmentMedia_height}}})}function Wf(e,n,r,i){let[a,o]=t.Vn`
    INSERT OR REPLACE INTO recentGifs (
      id,
      title,
      description,
      previewMedia_url,
      previewMedia_width,
      previewMedia_height,
      attachmentMedia_url,
      attachmentMedia_width,
      attachmentMedia_height,
      lastUsedAt
    ) VALUES (
      ${n.id},
      ${n.title},
      ${n.description},
      ${n.previewMedia.url},
      ${n.previewMedia.width},
      ${n.previewMedia.height},
      ${n.attachmentMedia.url},
      ${n.attachmentMedia.width},
      ${n.attachmentMedia.height},
      ${r}
    );
  `,[s,c]=t.Vn`
    DELETE FROM recentGifs
    WHERE id NOT IN (
      SELECT id FROM recentGifs
      ORDER BY lastUsedAt DESC
      LIMIT ${i}
    );
  `;e.transaction(()=>{e.prepare(a).run(o),e.prepare(s).run(c)})()}function Gf(e,n){let[r,i]=t.Vn`
    DELETE FROM recentGifs
    WHERE id = ${n}
  `;e.prepare(r).run(i)}function Kf(e){return e.transaction(()=>{let n=e.prepare(`SELECT * FROM badges`).all(),r=e.prepare(`SELECT * FROM badgeImageFiles`).all(),a=new Map;for(let e of r){let{badgeId:n,order:r,localPath:o,url:s,theme:c}=e,l=a.get(n)||[];l[r]={...l[r],[i.yr(c)]:{localPath:t.L(o),url:s}},a.set(n,l)}return n.map(e=>({id:e.id,category:i.xr(e.category),name:e.name,descriptionTemplate:e.descriptionTemplate,images:(a.get(e.id)||[]).filter(t.Va)}))})()}function qf(e,t){let n=e.prepare(`
    INSERT OR REPLACE INTO badges (
      id,
      category,
      name,
      descriptionTemplate
    ) VALUES (
      $id,
      $category,
      $name,
      $descriptionTemplate
    );
    `),r=e.prepare(`SELECT url, localPath FROM badgeImageFiles WHERE badgeId = $badgeId`),i=e.prepare(`
    INSERT INTO badgeImageFiles (
      badgeId,
      'order',
      url,
      localPath,
      theme
    ) VALUES (
      $badgeId,
      $order,
      $url,
      $localPath,
      $theme
    );
    `);e.transaction(()=>{t.forEach(e=>{let{id:t}=e,a=new Map;for(let{url:e,localPath:n}of r.all({badgeId:t}))n&&a.set(e,n);n.run({id:t,category:e.category,name:e.name,descriptionTemplate:e.descriptionTemplate});for(let[n,r]of e.images.entries())for(let[e,o]of Object.entries(r))i.run({badgeId:t,localPath:o.localPath||a.get(o.url)||null,order:n,theme:e,url:o.url})})})()}function Jf(e,t,n){e.prepare(`UPDATE badgeImageFiles SET localPath = $localPath WHERE url = $url`).run({url:t,localPath:n})}function Yf(e){let t=e.prepare(`SELECT localPath FROM badgeImageFiles WHERE localPath IS NOT NULL`,{pluck:!0}).all();return new Set(t)}function Xf(e,n=!1){let r=!0;try{let t=e.pragma(`integrity_check`);t.length===1&&t.at(0)?.integrity_check===`ok`?V.info(`runCorruptionChecks: general integrity is ok`):(V.error(`runCorruptionChecks: general integrity is not ok`,t),r=!1)}catch(e){V.error(`runCorruptionChecks: general integrity check error`,t.co(e)),r=!1}try{e.exec(`INSERT INTO messages_fts(messages_fts) VALUES('integrity-check')`),V.info(`runCorruptionChecks: FTS5 integrity ok`)}catch(i){if(V.error(`runCorruptionChecks: FTS5 integrity check error.`,t.co(i)),r=!1,!n){try{e.exec(`INSERT INTO messages_fts(messages_fts) VALUES('rebuild');`),V.info(`runCorruptionChecks: FTS5 index rebuilt`)}catch(e){return V.error(`runCorruptionChecks: FTS5 recovery failed`,t.co(e)),!1}return V.info(`runCorruptionChecks: retrying`),Xf(e,!0)}}return r}function Zf(e){return{...B(e,`senderKeyInfoJson`),allowsReplies:!!e.allowsReplies,deletedAtTimestamp:e.deletedAtTimestamp||void 0,isBlockList:!!e.isBlockList,senderKeyInfo:e.senderKeyInfoJson?JSON.parse(e.senderKeyInfoJson):void 0,storageID:e.storageID||void 0,storageVersion:e.storageVersion||void 0,storageNeedsSync:!!e.storageNeedsSync,storageUnknownFields:e.storageUnknownFields||void 0}}function Qf(e){return{...B(e,`senderKeyInfo`),allowsReplies:+!!e.allowsReplies,deletedAtTimestamp:e.deletedAtTimestamp||null,isBlockList:+!!e.isBlockList,senderKeyInfoJson:e.senderKeyInfo?JSON.stringify(e.senderKeyInfo):null,storageID:e.storageID||null,storageVersion:e.storageVersion||null,storageNeedsSync:+!!e.storageNeedsSync,storageUnknownFields:e.storageUnknownFields||null}}function $f(e){return e.prepare(`SELECT * FROM storyDistributions;`).all().map(Zf)}function ep(e){return e.prepare(`SELECT * FROM storyDistributionMembers;`).all()}function tp(e){e.prepare(`DELETE FROM storyDistributions;`).run()}function np(e,n){t.ca(n.name,`Distribution list does not have a valid name`),e.transaction(()=>{let t=Qf(n);e.prepare(`
      INSERT INTO storyDistributions(
        id,
        name,
        deletedAtTimestamp,
        allowsReplies,
        isBlockList,
        senderKeyInfoJson,
        storageID,
        storageVersion,
        storageUnknownFields,
        storageNeedsSync
      ) VALUES (
        $id,
        $name,
        $deletedAtTimestamp,
        $allowsReplies,
        $isBlockList,
        $senderKeyInfoJson,
        $storageID,
        $storageVersion,
        $storageUnknownFields,
        $storageNeedsSync
      );
      `).run(t);let{id:r,members:i}=n,a=e.prepare(`
      INSERT OR REPLACE INTO storyDistributionMembers (
        listId,
        serviceId
      ) VALUES (
        $listId,
        $serviceId
      );
      `);for(let e of i)a.run({listId:r,serviceId:e})})()}function rp(e){let t=$f(e),n=Ks(ep(e),e=>e.listId);return t.map(e=>({...e,members:(n[e.id]||[]).map(e=>e.serviceId)}))}function ip(e,t){let n=e.prepare(`SELECT * FROM storyDistributions WHERE id = $id;`).get({id:t});if(!n)return;let r=e.prepare(`SELECT serviceId FROM storyDistributionMembers WHERE listId = $id;`).all({id:t});return{...Zf(n),members:r.map(({serviceId:e})=>e)}}function ap(e,n){let r=Qf(n);r.deletedAtTimestamp?t.ca(!r.name,`Attempt to delete distribution list but still has a name`):t.ca(r.name,`Cannot clear distribution list name without deletedAtTimestamp set`),e.prepare(`
    UPDATE storyDistributions
    SET
      name = $name,
      deletedAtTimestamp = $deletedAtTimestamp,
      allowsReplies = $allowsReplies,
      isBlockList = $isBlockList,
      senderKeyInfoJson = $senderKeyInfoJson,
      storageID = $storageID,
      storageVersion = $storageVersion,
      storageUnknownFields = $storageUnknownFields,
      storageNeedsSync = $storageNeedsSync
    WHERE id = $id
    `).run(r)}function op(e,n,{toAdd:r,toRemove:i}){let a=e.prepare(`
    INSERT OR REPLACE INTO storyDistributionMembers (
      listId,
      serviceId
    ) VALUES (
      $listId,
      $serviceId
    );
    `);for(let e of r)a.run({listId:n,serviceId:e});t.Cn(e,i,(r,i)=>{let[a,o]=t.Vn`
        DELETE FROM storyDistributionMembers
        WHERE listId = ${n} AND serviceId IN (${t.Gn(r)});
      `;e.prepare(a,{persistent:i}).run(o)})}function sp(e,t,{toAdd:n,toRemove:r}){n.length||r.length?e.transaction(()=>{ap(e,t),op(e,t.id,{toAdd:n,toRemove:r})})():ap(e,t)}function cp(e,t){e.prepare(`DELETE FROM storyDistributions WHERE id = $id;`).run({id:t})}function lp(e){return e.prepare(`SELECT * FROM storyReads;`).all()}function up(e){e.prepare(`DELETE FROM storyReads;`).run()}function dp(e,t){e.prepare(`
    INSERT OR REPLACE INTO storyReads(
      authorId,
      conversationId,
      storyId,
      storyReadDate
    ) VALUES (
      $authorId,
      $conversationId,
      $storyId,
      $storyReadDate
    );
    `).run(t)}function fp(e,{authorId:t,conversationId:n,limit:r}){let i=r||5;return e.prepare(`
      SELECT * FROM storyReads
      WHERE
        authorId = $authorId AND
        ($conversationId IS NULL OR conversationId = $conversationId)
      ORDER BY storyReadDate DESC
      LIMIT $limit;
      `).all({authorId:t,conversationId:n||null,limit:i})}function pp(e,t){return e.prepare(`
      SELECT count(1) FROM storyReads
      WHERE conversationId = $conversationId;
      `,{pluck:!0}).get({conversationId:t})??0}function mp(e){return{...B(e,[`allowedMembersJson`,`scheduleDaysEnabledJson`]),emoji:e.emoji??void 0,allowAllCalls:!!e.allowAllCalls,allowAllMentions:!!e.allowAllMentions,scheduleEnabled:!!e.scheduleEnabled,allowedMembers:e.allowedMembersJson?new Set(JSON.parse(e.allowedMembersJson)):new Set,scheduleStartTime:e.scheduleStartTime||void 0,scheduleEndTime:e.scheduleEndTime||void 0,scheduleDaysEnabled:e.scheduleDaysEnabledJson?JSON.parse(e.scheduleDaysEnabledJson):void 0,deletedAtTimestampMs:e.deletedAtTimestampMs||void 0,storageID:e.storageID||void 0,storageVersion:e.storageVersion||void 0,storageNeedsSync:!!e.storageNeedsSync,storageUnknownFields:e.storageUnknownFields||void 0}}function hp(e){return{...B(e,[`allowedMembers`,`scheduleDaysEnabled`]),emoji:e.emoji||null,allowAllCalls:+!!e.allowAllCalls,allowAllMentions:+!!e.allowAllMentions,scheduleEnabled:+!!e.scheduleEnabled,allowedMembersJson:e.allowedMembers?JSON.stringify(Array.from(e.allowedMembers)):null,scheduleStartTime:e.scheduleStartTime||null,scheduleEndTime:e.scheduleEndTime||null,scheduleDaysEnabledJson:e.scheduleDaysEnabled?JSON.stringify(e.scheduleDaysEnabled):null,deletedAtTimestampMs:e.deletedAtTimestampMs||null,storageID:e.storageID||null,storageVersion:e.storageVersion||null,storageNeedsSync:+!!e.storageNeedsSync,storageUnknownFields:e.storageUnknownFields||null}}function gp(e){return e.prepare(`SELECT * FROM notificationProfiles ORDER BY createdAtMs DESC;`).all().map(mp)}function _p(e,n){let[r,i]=t.Vn`SELECT * FROM notificationProfiles WHERE id = ${n}`,a=e.prepare(r).get(i);if(a)return mp(a)}function vp(e){e.prepare(`DELETE FROM notificationProfiles;`).run()}function yp(e,n){let[r,i]=t.Vn`DELETE FROM notificationProfiles WHERE id = ${n}`;e.prepare(r).run(i)}function bp(e,n){let r=new Date().getTime(),i=_p(e,n);if(i&&i.deletedAtTimestampMs)return V.warn(`markNotificationProfileDeleted: Notification profile ${n} already had deletedAtTimestampMs set`),i.deletedAtTimestampMs;let[a,o]=t.Vn`
      UPDATE notificationProfiles
      SET
        deletedAtTimestampMs = ${r},
        storageNeedsSync = 1
      WHERE
        id = ${n} AND
        deletedAtTimestampMs IS NULL
      RETURNING deletedAtTimestampMs`;return e.prepare(a).get(o)?.deletedAtTimestampMs}function xp(e,n){t.ca(n.name,`Notification profile does not have a valid name`);let r=hp(n);e.prepare(`
      INSERT INTO notificationProfiles(
        id,
        name,
        emoji,
        color,
        createdAtMs,
        allowAllCalls,
        allowAllMentions,
        allowedMembersJson,
        scheduleEnabled,
        scheduleStartTime,
        scheduleEndTime,
        scheduleDaysEnabledJson,
        deletedAtTimestampMs,
        storageID,
        storageVersion,
        storageUnknownFields,
        storageNeedsSync
      ) VALUES (
        $id,
        $name,
        $emoji,
        $color,
        $createdAtMs,
        $allowAllCalls,
        $allowAllMentions,
        $allowedMembersJson,
        $scheduleEnabled,
        $scheduleStartTime,
        $scheduleEndTime,
        $scheduleDaysEnabledJson,
        $deletedAtTimestampMs,
        $storageID,
        $storageVersion,
        $storageUnknownFields,
        $storageNeedsSync
      );
      `).run(r)}function Sp(e,n){t.ca(n.name,`Notification profile does not have a valid name`),e.transaction(()=>{let t=hp(n);e.prepare(`
      UPDATE notificationProfiles SET
        name = $name,
        emoji = $emoji,
        color = $color,
        createdAtMs = $createdAtMs,
        allowAllCalls = $allowAllCalls,
        allowAllMentions = $allowAllMentions,
        allowedMembersJson = $allowedMembersJson,
        scheduleEnabled = $scheduleEnabled,
        scheduleStartTime = $scheduleStartTime,
        scheduleEndTime = $scheduleEndTime,
        scheduleDaysEnabledJson = $scheduleDaysEnabledJson,
        deletedAtTimestampMs = $deletedAtTimestampMs,
        storageID = $storageID,
        storageVersion = $storageVersion,
        storageUnknownFields = $storageUnknownFields,
        storageNeedsSync = $storageNeedsSync
      WHERE
        id = $id;
      `).run(t)})()}function Cp(e){e.transaction(()=>{e.exec(`
      --- Remove messages delete trigger for performance
      DROP   TRIGGER messages_on_delete;

      DELETE FROM attachment_downloads;
      DELETE FROM attachment_backup_jobs;
      DELETE FROM attachment_downloads_backup_stats;
      DELETE FROM account;
      DELETE FROM attachments_protected_from_deletion;
      DELETE FROM backup_cdn_object_metadata;
      DELETE FROM badgeImageFiles;
      DELETE FROM badges;
      DELETE FROM callLinks;
      DELETE FROM callsHistory;
      DELETE FROM chatFolders;
      DELETE FROM conversations;
      DELETE FROM customChatColors;
      DELETE FROM defunctCallLinks;
      DELETE FROM donationReceipts;
      DELETE FROM favorite_stickers;
      DELETE FROM groupCallRingCancellations;
      DELETE FROM groupSendCombinedEndorsement;
      DELETE FROM groupSendMemberEndorsement;
      DELETE FROM identityKeys;
      DELETE FROM items;
      DELETE FROM jobs;
      DELETE FROM key_transparency_account_data;
      DELETE FROM kyberPreKeys;
      DELETE FROM megaphones;
      DELETE FROM message_attachments;
      DELETE FROM messages_fts;
      DELETE FROM messages;
      DELETE FROM notificationProfiles;
      DELETE FROM pinnedMessages;
      DELETE FROM preKeys;
      DELETE FROM reactions;
      DELETE FROM recentEmojis;
      DELETE FROM recentGifs;
      DELETE FROM senderKeys;
      DELETE FROM sendLogMessageIds;
      DELETE FROM sendLogPayloads;
      DELETE FROM sendLogRecipients;
      DELETE FROM sessions;
      DELETE FROM signedPreKeys;
      DELETE FROM sticker_packs;
      DELETE FROM sticker_references;
      DELETE FROM stickers;
      DELETE FROM storyDistributionMembers;
      DELETE FROM storyDistributions;
      DELETE FROM storyReads;
      DELETE FROM syncTasks;
      DELETE FROM unprocessed;
      DELETE FROM uninstalled_sticker_packs;

      --- There must always be exactly one account row, this resets it
      INSERT INTO account (id) VALUES (1);

      INSERT INTO messages_fts(messages_fts) VALUES('optimize');


      --- Re-create the messages delete trigger
      --- See migration 45
      CREATE TRIGGER messages_on_delete AFTER DELETE ON messages BEGIN
        DELETE FROM messages_fts WHERE rowid = old.rowid;
        DELETE FROM sendLogPayloads WHERE id IN (
          SELECT payloadId FROM sendLogMessageIds
          WHERE messageId = old.id
        );
        DELETE FROM reactions WHERE rowid IN (
          SELECT rowid FROM reactions
          WHERE messageId = old.id
        );
        DELETE FROM storyReads WHERE storyId = old.storyId;
      END;
    `),Xd(e)})()}function wp(e,n){e.transaction(()=>{e.exec(`
      DELETE FROM attachment_backup_jobs;
      DELETE FROM attachment_downloads;
      DELETE FROM backup_cdn_object_metadata;
      DELETE FROM groupSendCombinedEndorsement;
      DELETE FROM groupSendMemberEndorsement;
      DELETE FROM jobs;
      DELETE FROM key_transparency_account_data;
      DELETE FROM kyberPreKeys;
      DELETE FROM preKeys;
      DELETE FROM senderKeys;
      DELETE FROM sendLogMessageIds;
      DELETE FROM sendLogPayloads;
      DELETE FROM sendLogRecipients;
      DELETE FROM sessions;
      DELETE FROM signedPreKeys;
      DELETE FROM syncTasks;
      DELETE FROM unprocessed;
      `);let r=e.prepare(`SELECT id FROM items`,{pluck:!0}).all(),a=new Set(i.ot);n&&(a=a.union(new Set(i.st)));for(let n of r)a.has(n)||t.zn(e,`items`,n);e.exec(`
        UPDATE storyDistributions SET senderKeyInfoJson = NULL;
      `);let[o,s]=t.Vn`
      UPDATE conversations
      SET
        expireTimerVersion = ${1},
        json = json_remove(
          json,
          '$.senderKeyInfo',
          '$.storageID',
          '$.needsStorageServiceSync',
          '$.storageUnknownFields',
          '$.expireTimerVersion'
        );
    `;e.prepare(o).run(s)})()}function Tp(e){e.exec(`
    -- Conversations
    UPDATE conversations
    SET
      json = json_remove(json, '$.storageID', '$.needsStorageServiceSync', '$.storageUnknownFields');

    -- Stickers
    UPDATE sticker_packs
    SET
      storageID = null,
      storageVersion = null,
      storageUnknownFields = null,
      storageNeedsSync = 0;

    UPDATE uninstalled_sticker_packs
    SET
      storageID = null,
      storageVersion = null,
      storageUnknownFields = null,
      storageNeedsSync = 0;

    -- Story Distribution Lists
    UPDATE storyDistributions
    SET
      storageID = null,
      storageVersion = null,
      storageUnknownFields = null,
      storageNeedsSync = 0;

    -- Call links
    UPDATE callLinks
    SET
      storageID = null,
      storageVersion = null,
      storageUnknownFields = null,
      storageNeedsSync = 0;

    -- Chat Folders
    UPDATE chatFolders
    SET
      storageID = null,
      storageVersion = null,
      storageUnknownFields = null,
      storageNeedsSync = 0;

    -- Notification Profiles
    UPDATE notificationProfiles
    SET
      storageID = null,
      storageVersion = null,
      storageUnknownFields = null,
      storageNeedsSync = 0;
  `)}function Ep(e,n,{maxVersion:r}){return e.transaction(()=>N(e,e.prepare(`
      SELECT ${t._n.join(`, `)}
      FROM messages
      WHERE
        (schemaVersion IS NULL OR schemaVersion < $maxVersion) AND
        IFNULL(
          json_extract(json, '$.schemaMigrationAttempts'),
          0
        ) < $maxAttempts
      LIMIT $limit;
      `).all({maxVersion:r,maxAttempts:5,limit:n})))()}function Dp(e,n){t.Cn(e,n,(n,r)=>{let[i,a]=t.Vn`
        UPDATE
          messages
        SET
          json = json_set(
            json,
            '$.schemaMigrationAttempts',
            IFNULL(json -> '$.schemaMigrationAttempts', 0) + 1
          )
        WHERE
          id IN (${t.Gn(n)})
      `;e.prepare(i,{persistent:r}).run(a)})}function Op(e,t,n){return n==null?e.prepare(`
    SELECT DISTINCT serverGuid
    FROM messages
    WHERE conversationId = $conversationId
    AND type IS NOT 'outgoing'
    AND serverGuid IS NOT NULL
    ORDER BY received_at DESC, sent_at DESC
    LIMIT $limit;
    `,{pluck:!0}).all({conversationId:t,limit:3}):e.prepare(`
    SELECT DISTINCT serverGuid
    FROM messages
    WHERE conversationId = $conversationId
    AND sourceServiceId = $sourceServiceId
    AND type IS NOT 'outgoing'
    AND serverGuid IS NOT NULL
    ORDER BY received_at DESC, sent_at DESC
    LIMIT $limit;
    `,{pluck:!0}).all({conversationId:t,sourceServiceId:n,limit:3})}function kp(e,t){let n=t,r=new Set,a=new Set,{messages:o,cursor:s}=jp(e,n);for(let e of o){let{externalAttachments:t,externalDownloads:n}=i.c(e);t.forEach(e=>r.add(e)),n.forEach(e=>a.add(e))}return{attachments:Array.from(r),downloads:Array.from(a),cursor:s}}function Ap(e,t){Mp(e,t)}function jp(e,n){let r=vc(e,`only temp table use`),i=1e3;return r.transaction(()=>{let a=n?.count??0;t.ca(!n?.done,`pageMessages: iteration cannot be restarted`);let s;if(n===void 0){s=(0,o.randomBytes)(8).toString(`hex`);let t=Rl(e);V.info(`pageMessages(${s}): Starting iteration through ${t} messages`),r.exec(`
        CREATE TEMP TABLE tmp_${s}_updated_messages
          (rowid INTEGER PRIMARY KEY, received_at INTEGER, sent_at INTEGER);

        CREATE INDEX tmp_${s}_updated_messages_received_at
          ON tmp_${s}_updated_messages (received_at ASC, sent_at ASC);

        INSERT INTO tmp_${s}_updated_messages
          (rowid, received_at, sent_at)
          SELECT rowid, received_at, sent_at FROM messages
          ORDER BY received_at ASC, sent_at ASC;

        CREATE TEMP TRIGGER tmp_${s}_message_updates
        UPDATE OF json ON messages
        BEGIN
          INSERT OR IGNORE INTO tmp_${s}_updated_messages
          (rowid, received_at, sent_at)
          VALUES (NEW.rowid, NEW.received_at, NEW.sent_at);
        END;

        CREATE TEMP TRIGGER tmp_${s}_message_inserts
        AFTER INSERT ON messages
        BEGIN
          INSERT OR IGNORE INTO tmp_${s}_updated_messages
          (rowid, received_at, sent_at)
          VALUES (NEW.rowid, NEW.received_at, NEW.sent_at);
        END;
        `)}else ({runId:s}=n);let c=r.prepare(`
      DELETE FROM tmp_${s}_updated_messages
      RETURNING rowid
      ORDER BY received_at ASC, sent_at ASC
      LIMIT $chunkSize;
    `,{pluck:!0}).all({chunkSize:i}),l=t.Cn(r,c,(n,i)=>N(e,r.prepare(`
          SELECT ${t._n.join(`, `)}
          FROM messages
          WHERE rowid IN (${Array(n.length).fill(`?`).join(`,`)});
          `,{persistent:i}).all(n)));a+=l.length;let u=c.length<i;return{messages:l,cursor:{runId:s,count:a,done:u}}})()}function Mp(e,{runId:t,count:n,done:r}){let i=vc(e,`only temp table use`),a=`finishPageMessages(${t})`;r||V.warn(`${a}: iteration not finished`),V.info(`${a}: reached the end after processing ${n} messages`),i.exec(`
    DROP TABLE tmp_${t}_updated_messages;
    DROP TRIGGER tmp_${t}_message_updates;
    DROP TRIGGER tmp_${t}_message_inserts;
  `)}function Np(e,n){let r=1e3,[i,a]=t.Vn`
    SELECT
      rowid,
      ${t.vn}
    FROM messages
    WHERE
      rowid > ${n?.lastRowId??0}
    ORDER BY rowid ASC
    LIMIT ${r}
  `,o=e.prepare(i).all(a);return{cursor:{lastRowId:o.at(-1)?.rowid??0,done:o.length<r},messages:N(e,o)}}function Pp(e){let t=[],n=Xc(e,`backupDownloadPath`);return n&&t.push(n.value),t}function Fp(e){let n=new Set,r=!1,a=``,o=Tl(e);V.info(`getKnownConversationAttachments: About to iterate through ${o}`);let s=e.prepare(`
      SELECT json FROM conversations
      WHERE id > $id
      ORDER BY id ASC
      LIMIT $chunkSize;
    `);for(;!r;){let e=Zs(s.all({id:a,chunkSize:500}),e=>t.In(e.json));e.forEach(e=>{i.i(e).forEach(e=>n.add(e))});let o=Xs(e);o&&({id:a}=o),r=e.length<500}return V.info(`getKnownConversationAttachments: Done processing`),Array.from(n)}function Ip(e,t){let n=Gs(Zs(t,e=>[e,!0])),r=Of(e);V.info(`removeKnownStickers: About to iterate through ${r} stickers`);let i=0,a=!1,o=0;for(;!a;){let t=e.prepare(`
        SELECT rowid, path FROM stickers
        WHERE rowid > $rowid
        ORDER BY rowid ASC
        LIMIT $chunkSize;
        `).all({rowid:o,chunkSize:50});t.map(e=>e.path).forEach(e=>{delete n[e]});let r=Xs(t);r&&({rowid:o}=r),a=t.length<50,i+=t.length}return V.info(`removeKnownStickers: Done processing ${i} stickers`),Object.keys(n)}function Lp(e,n){let r=Gs(Zs(n,e=>[e,!0])),a=Tl(e);V.info(`removeKnownDraftAttachments: About to iterate through ${a} conversations`);let o=!1,s=0,c=0;for(;!o;){let n=e.prepare(`
        SELECT json FROM conversations
        WHERE id > $id
        ORDER BY id ASC
        LIMIT $chunkSize;
        `).all({id:c,chunkSize:50}).map(e=>t.In(e.json));n.forEach(e=>{i.a(e).forEach(e=>{delete r[e]})});let a=Xs(n);a&&({id:c}=a),o=n.length<50,s+=n.length}return V.info(`removeKnownDraftAttachments: Done processing ${s} conversations`),Object.keys(r)}function Rp(e,n){return e.prepare(`
      SELECT id, timestamp, data
      FROM jobs
      WHERE queueType = $queueType
      ORDER BY timestamp;
      `).all({queueType:n}).map(e=>({id:e.id,queueType:n,timestamp:e.timestamp,data:t.Va(e.data)?JSON.parse(e.data):void 0}))}function X(e,n){e.prepare(`
      INSERT INTO jobs
      (id, queueType, timestamp, data)
      VALUES
      ($id, $queueType, $timestamp, $data);
    `).run({id:n.id,queueType:n.queueType,timestamp:n.timestamp,data:t.Va(n.data)?JSON.stringify(n.data):null})}function zp(e,t){e.prepare(`DELETE FROM jobs WHERE id = $id`).run({id:t})}function Bp(e,t){return e.prepare(`
  SELECT EXISTS (
    SELECT 1 FROM groupCallRingCancellations
    WHERE ringId = $ringId
    AND createdAt >= $ringsOlderThanThisAreIgnored
  );
  `,{pluck:!0,bigint:!0}).get({ringId:t,ringsOlderThanThisAreIgnored:Date.now()-Hp})===1n}function Vp(e,t){e.prepare(`
    INSERT INTO groupCallRingCancellations (ringId, createdAt)
    VALUES ($ringId, $createdAt)
    ON CONFLICT (ringId) DO NOTHING;
    `,{bigint:!0}).run({ringId:t,createdAt:Date.now()})}const Hp=30*t.lr;function Up(e){e.prepare(`
    DELETE FROM groupCallRingCancellations
    WHERE createdAt < $expiredRingTime;
    `).run({expiredRingTime:Date.now()-Hp})}function Wp(e){return e.prepare(`
SELECT MAX(counter)
FROM
  (
    SELECT MAX(received_at) AS counter FROM messages
    UNION
    SELECT MAX(timestamp) AS counter FROM unprocessed
  )
`,{pluck:!0}).get()}function Gp(e){return Qs({messageCount:Rl(e),conversationCount:Tl(e),sessionCount:t.An(e,`sessions`),senderKeyCount:t.An(e,`senderKeys`)},i.Tr)}function Kp(e){let[n,r]=t.Vn`
    UPDATE conversations
    SET
      bubbleColorPreset = NULL,
      customChatColorId = NULL;
  `;e.prepare(n).run(r)}function qp(e){e.exec(`
    UPDATE conversations
    SET
      json = json_remove(json, '$.profileKeyCredential')
    `)}function Jp(e,n,r,i){e.transaction(()=>{au(e,n,{ourAci:r,alreadyInTransaction:!0});try{for(let{conversationId:n,messageId:r,readStatus:a,sentAt:o}of i){let[i,s]=t.Vn`
        INSERT INTO edited_messages (
          conversationId,
          messageId,
          sentAt,
          readStatus
        ) VALUES (
          ${n},
          ${r},
          ${o},
          ${a??null}
        );
      `;e.prepare(i).run(s)}}catch(r){let[i,a]=t.Vn`
        SELECT EXISTS(
          SELECT 1 FROM messages
          WHERE messages.id = ${n.id}
        );
      `;if(e.prepare(i,{pluck:!0}).get(a)!==1)V.warn(`saveEditedMessages: save failed because message does not exist`);else throw r}})()}function Yp(e,t,n,r){return Jp(e,t,n,[r])}function Xp(e){return e.prepare(`
      SELECT * FROM edited_messages;
      `).all({})}function Zp(e,{conversationId:n,readMessageReceivedAt:r}){return e.transaction(()=>{let[a,o]=t.Vn`
      SELECT
        ${t.Gn(t._n.filter(e=>e!==`sent_at`&&e!==`readStatus`).map(e=>t.Un`messages.${t.Wn(e)}`))},
        edited_messages.sentAt as sent_at,
        edited_messages.readStatus
      FROM edited_messages
      JOIN messages
        ON messages.id = edited_messages.messageId
      WHERE
        edited_messages.readStatus = ${i.rt.Unread} AND
        edited_messages.conversationId = ${n} AND
        messages.received_at <= ${r}
      ORDER BY messages.received_at DESC, messages.sent_at DESC;
    `,s=e.prepare(a).all(o),[c]=s;if(c!=null){let r=c.sent_at,[a,o]=t.Vn`
        UPDATE edited_messages
          SET
            readStatus = ${i.rt.Read}
          WHERE
            readStatus = ${i.rt.Unread} AND
            conversationId = ${n} AND
            sentAt <= ${r};
      `;e.prepare(a).run(o)}return N(e,s).map(e=>({originalReadStatus:e.readStatus??void 0,readStatus:i.rt.Read,seenStatus:i.w.Seen,...tc(e,[`conversationId`,`expirationStartTimestamp`,`id`,`received_at`,`sent_at`,`source`,`sourceServiceId`,`timestamp`,`type`])}))})()}function Qp(e){let[n,r]=t.Vn`
    SELECT schemaVersion, COUNT(1) as count from messages
    GROUP BY schemaVersion;
  `;return e.prepare(n).all(r).sort((e,t)=>e.schemaVersion-t.schemaVersion)}function $p(e,n){return e.transaction(()=>{let[r,i]=t.Vn`
      SELECT * from messages
      WHERE schemaVersion = ${n}
      ORDER BY RANDOM()
      LIMIT 2;
    `;return N(e,e.prepare(r).all(i))})()}function em(e){e.transaction(()=>{Yc(e,{id:`messageInsertTriggersDisabled`,value:!0}),e.exec(`DROP TRIGGER IF EXISTS messages_on_insert;`),e.exec(`DROP TRIGGER IF EXISTS messages_on_insert_insert_mentions;`)})()}const tm=`
  SELECT messages.id, bodyRanges.value ->> 'mentionAci' as mentionAci,
    bodyRanges.value ->> 'start' as start,
    bodyRanges.value ->> 'length' as length
  FROM messages, json_each(messages.json ->> 'bodyRanges') as bodyRanges
  WHERE bodyRanges.value ->> 'mentionAci' IS NOT NULL
`;function nm(e){e.pragma(`checkpoint_fullfsync = false`),e.pragma(`synchronous = OFF`)}function rm(e){e.pragma(`checkpoint_fullfsync = true`),e.pragma(`synchronous = FULL`),e.pragma(`wal_checkpoint(FULL)`)}function im(e){e.transaction(()=>{om(e),am(e),e.exec(`DROP TRIGGER IF EXISTS messages_on_insert`),e.exec(Ln),e.exec(`DROP TRIGGER IF EXISTS messages_on_insert_insert_mentions`),e.exec(`
      CREATE TRIGGER messages_on_insert_insert_mentions AFTER INSERT ON messages
      BEGIN
        INSERT INTO mentions (messageId, mentionAci, start, length)
        ${tm}
        AND messages.id = new.id;
      END;
    `),Yc(e,{id:`messageInsertTriggersDisabled`,value:!1})})()}function am(e){e.exec(`
    DELETE FROM messages_fts;
    INSERT OR REPLACE INTO messages_fts (rowid, body)
      SELECT rowid, searchableText
      FROM messages
      WHERE isSearchable = 1;
  `)}function om(e){e.exec(`
    DELETE FROM mentions;
    INSERT INTO mentions (messageId, mentionAci, start, length)
    ${tm};
  `)}function sm(e){e.transaction(()=>{Xc(e,`messageInsertTriggersDisabled`)?.value&&(V.warn(`Message insert triggers were disabled; reenabling and backfilling data`),im(e))})()}function cm(e,t){let n;try{e.pragma(`query_only = on`),n=e.prepare(t).all()}finally{e.pragma(`query_only = off`)}return n}if(!d.parentPort)throw Error(`Must run as a worker thread`);const lm=d.parentPort;function Z(e,t){let n={type:`response`,seq:e,error:void 0,errorKind:void 0,response:t};lm.postMessage(n)}let Q,$=!1,um=!1;const dm=({seq:e,request:t},n=!1)=>{try{if(t.type===`init`){$=t.isPrimary,um=!1,$&&R.setOnCheckpointNeeded(e=>{let t={type:`walCheckpointNeeded`,reason:e};lm.postMessage(t)}),Q=pc({...t.options,isPrimary:$}),Z(e,void 0);return}if(um&&t.type===`close`){Z(e,void 0),process.exit(0);return}if(t.type===`removeDB`){try{Q&&=($?ic.close(Q):rc.close(Q),void 0)}catch{ws.error(`Failed to close database before removal`)}$&&gc(),um=!0,Z(e,void 0);return}if(!Q)throw Error(`Not initialized`);if(t.type===`close`){$?ic.close(Q):rc.close(Q),Q=void 0,Z(e,void 0),process.exit(0);return}if(t.type===`walCheckpoint`){Q!=null&&R.runImmediately(Q,ws,t.reason),Z(e,void 0);return}if(t.type===`sqlCall:read`||t.type===`sqlCall:write`){let n=(t.type===`sqlCall:read`?rc:ic)[t.method];if(typeof n!=`function`)throw Error(`Invalid sql method: ${t.method} ${n}`);let r=t.encoding===`js`?t.args:(0,f.deserialize)(t.data),i=performance.now(),a=n(Q,...r),o=performance.now()-i;Z(e,{result:t.encoding===`js`?a:(0,f.serialize)(a),duration:o})}else throw Error(`Unexpected request type`)}catch(i){let a=r.n(i);if((a===r.t.Corrupted||a===r.t.Logic)&&Q!=null&&ic.runCorruptionChecks(Q)&&!n&&(t.type===`sqlCall:read`||t.type===`sqlCall:write`))return ws.error(`Retrying request: ${t.type}`),dm({seq:e,request:t},!0);let o={type:`response`,seq:e,error:{name:i.name,message:i.message,stack:i.stack},errorKind:a,response:void 0};lm.postMessage(o)}};lm.on(`message`,e=>dm(e));
//# sourceURL=bundles:///workers/sql.js