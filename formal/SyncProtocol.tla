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
  \* Per-device relay sync cursor (monotonic sequence number)
  devCursor,
  \* Per-device catch-up status (TRUE once cursor reached relaySeq)
  devDrained,
  \* Relay monotonic sequence number
  relaySeq,
  \* Relay note slot: "absent" | "live" | "tombstoned"
  relayNote,
  \* Relay note LWW timestamp and seq
  relayNoteTime,
  relayNoteSeq,
  \* Relay note lists attachment (Boolean)
  relayNoteListsAtt,
  \* Relay attachment slot exists (Boolean)
  relayAttExists

vars == <<devNote, devTime, devHasAtt, devCursor, devDrained,
          relaySeq, relayNote, relayNoteTime, relayNoteSeq,
          relayNoteListsAtt, relayAttExists>>

Init ==
  /\ devNote = [d \in Devices |-> "absent"]
  /\ devTime = [d \in Devices |-> 0]
  /\ devHasAtt = [d \in Devices |-> FALSE]
  /\ devCursor = [d \in Devices |-> 0]
  /\ devDrained = [d \in Devices |-> FALSE]
  /\ relaySeq = 0
  /\ relayNote = "absent"
  /\ relayNoteTime = 0
  /\ relayNoteSeq = 0
  /\ relayNoteListsAtt = FALSE
  /\ relayAttExists = FALSE

LocalEdit(d, withAtt) ==
  /\ devNote[d] # "tombstoned"
  /\ devTime[d] < MaxClock
  /\ devNote' = [devNote EXCEPT ![d] = "live"]
  /\ devTime' = [devTime EXCEPT ![d] = @ + 1]
  /\ devHasAtt' = [devHasAtt EXCEPT ![d] = withAtt]
  /\ UNCHANGED <<devCursor, devDrained, relaySeq, relayNote, relayNoteTime,
                 relayNoteSeq, relayNoteListsAtt, relayAttExists>>

LocalDelete(d) ==
  /\ devNote[d] = "live"
  /\ devNote' = [devNote EXCEPT ![d] = "tombstoned"]
  /\ devHasAtt' = [devHasAtt EXCEPT ![d] = FALSE]
  /\ UNCHANGED <<devTime, devCursor, devDrained, relaySeq, relayNote, relayNoteTime,
                 relayNoteSeq, relayNoteListsAtt, relayAttExists>>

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
      nextSeq == relaySeq + 1
  IN
  /\ devNote' = [devNote EXCEPT ![d] = mergedNote]
  /\ devTime' = [devTime EXCEPT ![d] = mergedTime]
  /\ devHasAtt' = [devHasAtt EXCEPT ![d] = mergedHasAtt]
  /\ devCursor' = [devCursor EXCEPT ![d] = nextSeq]
  /\ devDrained' = [devDrained EXCEPT ![d] = TRUE]
  /\ relaySeq' = nextSeq
  /\ relayNote' = mergedNote
  /\ relayNoteTime' = mergedTime
  /\ relayNoteSeq' = nextSeq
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

Spec == Init /\ [][Next]_vars
=============================================================================
