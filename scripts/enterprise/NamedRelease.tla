--------------------------- MODULE NamedRelease ----------------------------
CONSTANT CheckIdentity, CheckAgain
Rights == {"zip", "cad", "price", "reply"}
Causes == {"review", "contact", "revision", "issuer", "revoked", "expired", "quality", "policy"}
VARIABLES mode, rights, pending, unsafe
vars == <<mode, rights, pending, unsafe>>
Init == /\ mode = "active"
        /\ rights \in SUBSET Rights
        /\ pending = "idle"
        /\ unsafe = FALSE

Current == mode = "active"
Allowed(field) == Current /\ (field = "preview" \/ field \in rights)
Immediate == \E field \in {"preview", "price", "reply"}, named \in BOOLEAN :
             /\ pending = "idle"
             /\ Allowed(field) /\ (named \/ ~CheckIdentity)
             /\ unsafe' = ~(Current /\ named /\ (field = "preview" \/ field \in rights))
             /\ UNCHANGED <<mode, rights, pending>>
Start == \E field \in {"zip", "cad"}, named \in BOOLEAN :
         /\ pending = "idle"
         /\ Allowed(field) /\ (named \/ ~CheckIdentity)
         /\ pending' = field
         /\ unsafe' = ~named
         /\ UNCHANGED <<mode, rights>>
Lapse == /\ Current
         /\ mode' \in IF pending = "idle" THEN Causes ELSE {"expired"}
         /\ UNCHANGED <<rights, pending, unsafe>>
Finish == /\ pending # "idle"
          /\ (~CheckAgain \/ Allowed(pending))
          /\ unsafe' = ~(Current /\ pending \in rights)
          /\ pending' = "idle"
          /\ UNCHANGED <<mode, rights>>
Refuse == /\ pending # "idle" /\ ~Current /\ CheckAgain
          /\ pending' = "idle"
          /\ UNCHANGED <<mode, rights, unsafe>>
Closed == /\ ~Current /\ pending = "idle" /\ UNCHANGED vars
Next == Immediate \/ Start \/ Lapse \/ Finish \/ Refuse \/ Closed
NamedCurrentOnly == ~unsafe
===========================================================================
