------------------------ MODULE ReleaseAuthority -------------------------
CONSTANT CheckReviewer, CheckIssuer, CheckCurrent, CheckEvidence, CheckPractice, CheckSeen, CheckGrant,
         CheckRoute, CheckExpiry, CheckBinding
Seats == {"engineering", "quality", "purchasing"}
Reviewers == {"first", "second", "third"}
Actors == Reviewers \cup {"previousEditor", "issuer"}
EvidenceLoss == {"missing", "replaced", "newHold", "importRevoked"}
AuthorityLoss == {"superseded", "revoked", "expired", "policy", "role", "withdrawn"}
VARIABLES signed, mode, unsafe
vars == <<signed, mode, unsafe>>
Init == /\ signed = [seat \in Seats |-> "vacant"]
        /\ mode \in {"current", "excluded"}
        /\ unsafe = FALSE

Signers == {signed[seat] : seat \in Seats}
Complete == "vacant" \notin Signers
Independent(actor) == actor \in Reviewers /\ actor \notin Signers
Approve == \E actor \in Reviewers \cup {"previousEditor"}, seat \in Seats :
           /\ signed[seat] = "vacant"
           /\ (~CheckReviewer \/ Independent(actor))
           /\ signed' = [signed EXCEPT ![seat] = actor]
           /\ unsafe' = ~Independent(actor)
           /\ UNCHANGED mode
Lapse == /\ Complete /\ mode = "current"
         /\ mode' \in ((AuthorityLoss \ {"withdrawn"}) \cup EvidenceLoss)
         /\ UNCHANGED <<signed, unsafe>>
\* The same signed lot stays in the database. Its practice inspection can no
\* longer count after the local sandbox is turned off.
LeaveSandbox == /\ Complete /\ mode = "current"
                /\ mode' = "practice"
                /\ UNCHANGED <<signed, unsafe>>
ExpireDeviation == /\ Complete /\ mode = "current"
                   /\ mode' = "deviationExpired"
                   /\ UNCHANGED <<signed, unsafe>>
Regrant == /\ Complete /\ mode = "importRevoked"
           /\ mode' = "replacementGrant"
           /\ UNCHANGED <<signed, unsafe>>
EvidenceValid == /\ mode \notin EvidenceLoss
                 /\ (~CheckPractice \/ mode # "practice")
Change == \E seenGrant, seenReview \in BOOLEAN :
          /\ Complete /\ mode = "current"
          /\ (~CheckSeen \/ seenReview)
          /\ (~CheckGrant \/ seenGrant)
          /\ mode' = "withdrawn"
          /\ unsafe' = ~(seenReview /\ seenGrant)
          /\ UNCHANGED signed
Release == \E issuer \in Actors :
           /\ Complete
           /\ (~CheckIssuer \/ (issuer \notin Signers /\ issuer # "previousEditor"))
           /\ (~CheckCurrent \/ mode \notin AuthorityLoss)
           /\ (~CheckEvidence \/ EvidenceValid)
           /\ (~CheckRoute \/ mode # "excluded")
           /\ (~CheckExpiry \/ mode # "deviationExpired")
           /\ (~CheckBinding \/ mode # "replacementGrant")
           /\ unsafe' = ~(mode = "current" /\ issuer = "issuer" /\ Signers = Reviewers)
           /\ UNCHANGED <<signed, mode>>
Held == /\ mode # "current" /\ UNCHANGED vars
Next == Change \/ Approve \/ Lapse \/ LeaveSandbox \/ ExpireDeviation \/ Regrant \/ Release \/ Held
IndependentAndCurrent == ~unsafe
=========================================================================
