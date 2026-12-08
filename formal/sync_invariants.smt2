; Formal SMT-LIB 2 verification of Scraps Cache sync invariants (checked with Z3).
; Each (check-sat) checks the negation of a theorem: `unsat` means formally proved
; over all inputs in the mathematical domain (zero counterexamples exist).

(set-logic QF_LIA)

; ---------------------------------------------------------------------------
; Model of pickLatest(left, right) from src/lib/model/merge.ts
; A Side is a triple (time, writer, value) ordered lexicographically.
; ---------------------------------------------------------------------------
(define-fun ge-side ((t1 Int) (w1 Int) (v1 Int) (t2 Int) (w2 Int) (v2 Int)) Bool
  (or (> t1 t2)
      (and (= t1 t2) (> w1 w2))
      (and (= t1 t2) (= w1 w2) (>= v1 v2))))

(define-fun pick-t ((t1 Int) (w1 Int) (v1 Int) (t2 Int) (w2 Int) (v2 Int)) Int
  (ite (ge-side t1 w1 v1 t2 w2 v2) t1 t2))

(define-fun pick-w ((t1 Int) (w1 Int) (v1 Int) (t2 Int) (w2 Int) (v2 Int)) Int
  (ite (ge-side t1 w1 v1 t2 w2 v2) w1 w2))

(define-fun pick-v ((t1 Int) (w1 Int) (v1 Int) (t2 Int) (w2 Int) (v2 Int)) Int
  (ite (ge-side t1 w1 v1 t2 w2 v2) v1 v2))

; Theorem 1: Commutativity — pickLatest(a, b) == pickLatest(b, a) for all a, b
(push)
(declare-const t1 Int) (declare-const w1 Int) (declare-const v1 Int)
(declare-const t2 Int) (declare-const w2 Int) (declare-const v2 Int)
(assert (not (and
  (= (pick-t t1 w1 v1 t2 w2 v2) (pick-t t2 w2 v2 t1 w1 v1))
  (= (pick-w t1 w1 v1 t2 w2 v2) (pick-w t2 w2 v2 t1 w1 v1))
  (= (pick-v t1 w1 v1 t2 w2 v2) (pick-v t2 w2 v2 t1 w1 v1)))))
(check-sat)
(pop)

; Theorem 2: Associativity — pickLatest(pickLatest(a, b), c) == pickLatest(a, pickLatest(b, c))
(push)
(declare-const t1 Int) (declare-const w1 Int) (declare-const v1 Int)
(declare-const t2 Int) (declare-const w2 Int) (declare-const v2 Int)
(declare-const t3 Int) (declare-const w3 Int) (declare-const v3 Int)

(define-fun ab-t () Int (pick-t t1 w1 v1 t2 w2 v2))
(define-fun ab-w () Int (pick-w t1 w1 v1 t2 w2 v2))
(define-fun ab-v () Int (pick-v t1 w1 v1 t2 w2 v2))

(define-fun bc-t () Int (pick-t t2 w2 v2 t3 w3 v3))
(define-fun bc-w () Int (pick-w t2 w2 v2 t3 w3 v3))
(define-fun bc-v () Int (pick-v t2 w2 v2 t3 w3 v3))

(assert (not (and
  (= (pick-t ab-t ab-w ab-v t3 w3 v3) (pick-t t1 w1 v1 bc-t bc-w bc-v))
  (= (pick-w ab-t ab-w ab-v t3 w3 v3) (pick-w t1 w1 v1 bc-t bc-w bc-v))
  (= (pick-v ab-t ab-w ab-v t3 w3 v3) (pick-v t1 w1 v1 bc-t bc-w bc-v)))))
(check-sat)
(pop)

; Theorem 3: SyncClock.observe bounded-offset safety (src/lib/model/clock.ts)
; For any serverTime, sentAt, receivedAt, accepted offset is strictly in [-86400000, 86400000].
(push)
(declare-const serverTime Int)
(declare-const sentAt Int)
(declare-const receivedAt Int)
(define-fun MAX_RTT () Int 5000)
(define-fun MAX_OFFSET () Int 86400000)
(define-fun rtt () Int (- receivedAt sentAt))
(define-fun rawOffset () Int (- serverTime (div (+ sentAt receivedAt) 2)))
(define-fun clampedOffset () Int
  (ite (> rawOffset MAX_OFFSET) MAX_OFFSET
    (ite (< rawOffset (- 0 MAX_OFFSET)) (- 0 MAX_OFFSET) rawOffset)))
(assert (and (>= rtt 0) (<= rtt MAX_RTT)))
(assert (not (and (>= clampedOffset (- 0 MAX_OFFSET)) (<= clampedOffset MAX_OFFSET))))
(check-sat)
(pop)

; Theorem 4: Attachment GC safety (planDeletableKeys in src/lib/syncEngine.ts)
; An attachment slot is never deletable if referenced by a live non-tombstoned note,
; or while pullOnly, or while !catchUpComplete, or while waitingForUpload.
(push)
(declare-const noteExists Bool)
(declare-const noteTombstoned Bool)
(declare-const noteListsAtt Bool)
(declare-const pullOnly Bool)
(declare-const catchUpComplete Bool)
(declare-const waitingForUpload Bool)

(define-fun inCurrentKeys () Bool (and noteExists (not noteTombstoned) noteListsAtt))
(define-fun canDeleteAtt () Bool
  (and (not pullOnly)
       (not inCurrentKeys)
       catchUpComplete
       (not waitingForUpload)))

(assert (and canDeleteAtt
  (or (and noteExists (not noteTombstoned) noteListsAtt)
      pullOnly
      (not catchUpComplete)
      waitingForUpload)))
(check-sat)
(pop)
