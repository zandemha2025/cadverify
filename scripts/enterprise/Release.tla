---------------------------- MODULE Release ----------------------------
CONSTANT EnforceReview, CheckTerms, CheckArchive
VARIABLES ready, current, terms, link, pending, unsafe
vars == <<ready, current, terms, link, pending, unsafe>>
Init == /\ ready \in BOOLEAN
        /\ current = ready
        /\ terms = TRUE
        /\ link = FALSE
        /\ pending = FALSE
        /\ unsafe = FALSE

Reviewed == ready /\ current /\ terms
Allowed == (~EnforceReview \/ (ready /\ current)) /\ (~CheckTerms \/ terms)
\* Only saved reviews affect current. A refused write from an old tab leaves vars unchanged.
ReviewChanges == /\ current' = ~current
                 /\ UNCHANGED <<ready, terms, link, pending, unsafe>>
TermsChange == /\ terms' = ~terms
               /\ UNCHANGED <<ready, current, link, pending, unsafe>>
Share == /\ ~pending /\ ~link /\ Allowed
         /\ link' = TRUE
         /\ unsafe' = ~Reviewed
         /\ UNCHANGED <<ready, current, terms, pending>>
Revoke == /\ ~pending /\ link /\ link' = FALSE
          /\ UNCHANGED <<ready, current, terms, pending, unsafe>>
ReadLink == /\ ~pending /\ link /\ Allowed
            /\ unsafe' = ~Reviewed
            /\ UNCHANGED <<ready, current, terms, link, pending>>
StartArchive == /\ ~pending /\ Allowed /\ pending' = TRUE
                /\ UNCHANGED <<ready, current, terms, link, unsafe>>
FinishArchive == /\ pending /\ (Allowed \/ ~CheckArchive) /\ pending' = FALSE
                 /\ unsafe' = ~Reviewed
                 /\ UNCHANGED <<ready, current, terms, link>>
WithholdArchive == /\ pending /\ ~Allowed /\ CheckArchive /\ pending' = FALSE
                   /\ UNCHANGED <<ready, current, terms, link, unsafe>>
Next == ReviewChanges \/ TermsChange \/ Share \/ Revoke \/ ReadLink
        \/ StartArchive \/ FinishArchive \/ WithholdArchive
NoReleaseWithoutReview == ~unsafe
=======================================================================
