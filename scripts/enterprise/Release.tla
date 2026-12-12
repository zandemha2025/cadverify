---------------------------- MODULE Release ----------------------------
CONSTANT EnforceReview
VARIABLES ready, current, link, unsafe
vars == <<ready, current, link, unsafe>>
Init == /\ ready \in BOOLEAN
        /\ current = ready
        /\ link = FALSE
        /\ unsafe = FALSE

Allowed == ~EnforceReview \/ (ready /\ current)
ReviewChanges == /\ current' = ~current
                 /\ UNCHANGED <<ready, link, unsafe>>
Share == /\ ~link /\ Allowed
         /\ link' = TRUE
         /\ unsafe' = ~(ready /\ current)
         /\ UNCHANGED <<ready, current>>
Revoke == /\ link /\ link' = FALSE
          /\ UNCHANGED <<ready, current, unsafe>>
ReadLink == /\ link /\ Allowed
            /\ unsafe' = ~(ready /\ current)
            /\ UNCHANGED <<ready, current, link>>
Download == /\ Allowed
            /\ unsafe' = ~(ready /\ current)
            /\ UNCHANGED <<ready, current, link>>
Next == ReviewChanges \/ Share \/ Revoke \/ ReadLink \/ Download
NoReleaseWithoutReview == ~unsafe
=======================================================================
