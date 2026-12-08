; Formal SMT-LIB 2 verification of the pickLatest ordering (checked with Z3).
; Each (check-sat) checks the negation of a theorem: `unsat` means formally proved
; over all inputs in the mathematical domain (zero counterexamples exist).
; This is a hand-written model of pickLatest in src/lib/model/merge.ts, not bound to
; the source; merge.property.test.ts checks the code against the same ordering.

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
