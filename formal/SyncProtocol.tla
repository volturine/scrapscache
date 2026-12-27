---------------------------- MODULE SyncProtocol ----------------------------
EXTENDS Integers, FiniteSets

CONSTANTS Devices, MaxClock

VARIABLES
  \* Per-device local note state: "absent" | "live" | "tombstoned"
  devNote,
  \* Per-device local LWW version timestamp for the note
  devTime,
  \* Per-device local attachment presence (Boolean: live note lists attachment)
  devHasAtt,
  \* Per-device catch-up status (TRUE once it has synced)
  devDrained,
  \* Relay note slot: "absent" | "live" | "tombstoned"
  relayNote,
  \* Relay note LWW timestamp
  relayNoteTime,
  \* Relay note lists attachment (Boolean)
  relayNoteListsAtt,
  \* Relay attachment slot exists (Boolean)
  relayAttExists

vars == <<devNote, devTime, devHasAtt, devDrained,
          relayNote, relayNoteTime,
          relayNoteListsAtt, relayAttExists>>

Init ==
  /\ devNote = [d \in Devices |-> "absent"]
  /\ devTime = [d \in Devices |-> 0]
  /\ devHasAtt = [d \in Devices |-> FALSE]
  /\ devDrained = [d \in Devices |-> FALSE]
  /\ relayNote = "absent"
  /\ relayNoteTime = 0
  /\ relayNoteListsAtt = FALSE
  /\ relayAttExists = FALSE

LocalEdit(d, withAtt) ==
  /\ devNote[d] # "tombstoned"
  /\ devTime[d] < MaxClock
  /\ devNote' = [devNote EXCEPT ![d] = "live"]
  /\ devTime' = [devTime EXCEPT ![d] = @ + 1]
  /\ devHasAtt' = [devHasAtt EXCEPT ![d] = withAtt]
  /\ UNCHANGED <<devDrained, relayNote, relayNoteTime,
                 relayNoteListsAtt, relayAttExists>>

LocalDelete(d) ==
  /\ devNote[d] = "live"
  /\ devNote' = [devNote EXCEPT ![d] = "tombstoned"]
  /\ devHasAtt' = [devHasAtt EXCEPT ![d] = FALSE]
  /\ UNCHANGED <<devTime, devDrained, relayNote, relayNoteTime,
                 relayNoteListsAtt, relayAttExists>>

SyncRound(d) ==
  LET mergedNote ==
        IF devNote[d] = "tombstoned" \/ relayNote = "tombstoned" THEN "tombstoned"
        ELSE IF devNote[d] = "live" \/ relayNote = "live" THEN "live"
        ELSE "absent"
      mergedTime ==
        IF devTime[d] >= relayNoteTime THEN devTime[d] ELSE relayNoteTime
      mergedHasAtt ==
        IF mergedNote # "live" THEN FALSE
        ELSE IF devTime[d] > relayNoteTime THEN devHasAtt[d]
        ELSE IF relayNoteTime > devTime[d] THEN relayNoteListsAtt
        ELSE devHasAtt[d] \/ relayNoteListsAtt
      uploadAtt == mergedHasAtt \/ relayAttExists
      canGcAtt == devDrained[d] /\ ~mergedHasAtt /\ relayAttExists
      nextAttExists == IF canGcAtt THEN FALSE ELSE uploadAtt
  IN
  /\ devNote' = [devNote EXCEPT ![d] = mergedNote]
  /\ devTime' = [devTime EXCEPT ![d] = mergedTime]
  /\ devHasAtt' = [devHasAtt EXCEPT ![d] = mergedHasAtt]
  /\ devDrained' = [devDrained EXCEPT ![d] = TRUE]
  /\ relayNote' = mergedNote
  /\ relayNoteTime' = mergedTime
  /\ relayNoteListsAtt' = mergedHasAtt
  /\ relayAttExists' = nextAttExists

Next ==
  \E d \in Devices :
    \/ LocalEdit(d, FALSE)
    \/ LocalEdit(d, TRUE)
    \/ LocalDelete(d)
    \/ SyncRound(d)

\* Safety Invariant 1: Relay never lists an attachment whose bytes are absent
NoDanglingRelayAttachment ==
  relayNoteListsAtt => relayAttExists

\* Safety Invariant 2: Tombstoned note on relay never lists an attachment
NoTombstonedRelayAttachment ==
  (relayNote = "tombstoned") => ~relayNoteListsAtt

\* Safety Invariant 3: No device has an attachment on a non-live note
NoDeviceOrphanAttachment ==
  \A d \in Devices : (devNote[d] # "live") => ~devHasAtt[d]

TypeOK ==
  /\ devNote \in [Devices -> {"absent", "live", "tombstoned"}]
  /\ devTime \in [Devices -> 0..MaxClock]
  /\ devHasAtt \in [Devices -> BOOLEAN]
  /\ devDrained \in [Devices -> BOOLEAN]
  /\ relayNote \in {"absent", "live", "tombstoned"}
  /\ relayNoteTime \in 0..MaxClock
  /\ relayNoteListsAtt \in BOOLEAN
  /\ relayAttExists \in BOOLEAN

\* Safety property 4: a deleted note stays deleted, on every device and on the relay
NoSilentResurrection ==
  [][/\ relayNote = "tombstoned" => relayNote' = "tombstoned"
     /\ \A d \in Devices : devNote[d] = "tombstoned" => devNote'[d] = "tombstoned"]_vars

Converged ==
  \A d, e \in Devices :
    /\ devNote[d] = devNote[e]
    /\ devTime[d] = devTime[e]
    /\ devHasAtt[d] = devHasAtt[e]

\* Liveness property 5: edits and deletes are bounded by MaxClock, so once every
\* device keeps syncing, all devices end up agreeing and stay that way
EventualConvergence == <>[]Converged

Spec == Init /\ [][Next]_vars /\ \A d \in Devices : WF_vars(SyncRound(d))
=============================================================================
