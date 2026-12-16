---------------------------- MODULE Fabrication ----------------------------
CONSTANT CheckGrade, CheckAssembly, CheckManifest, CheckBreakdown, CheckAmount,
         CheckOperations, CheckFresh

VARIABLES request, bid, draft, source, fault
vars == <<request, bid, draft, source, fault>>

\* One approved use, one named contact, two versions and one replacement.
\* A pre-grade request may already contain a historical reply.
Init == /\ request \in {"legacy", "graded"}
        /\ bid = IF request = "legacy" THEN "historic" ELSE "none"
        /\ draft = "none"
        /\ source = "none"
        /\ fault = "none"

\* Exercise one price defect at a time. The service checks the numeric sum.
Submit == /\ bid \in {"none", "historic", "first"}
          /\ (request # "legacy" \/ ~CheckGrade)
          /\ \E defect \in {"none", "scope", "manifest", "material", "amount"} :
                /\ (defect # "scope" \/ ~CheckAssembly)
                /\ (defect # "manifest" \/ ~CheckManifest)
                /\ (defect # "material" \/ ~CheckBreakdown)
                /\ (defect # "amount" \/ ~CheckAmount)
                /\ fault' = IF request = "legacy" THEN "grade" ELSE defect
          /\ bid' = IF request = "replacement" THEN "fresh"
                    ELSE IF bid = "none" THEN "first" ELSE "corrected"
          /\ UNCHANGED <<request, draft, source>>

\* Both operation splits have the same unit total.
Prepare == /\ bid \in {"first", "corrected", "fresh"} /\ draft = "none"
           /\ \E sameSplit \in BOOLEAN :
                 /\ (sameSplit \/ ~CheckOperations)
                 /\ fault' = IF sameSplit THEN "none" ELSE "operations"
           /\ draft' = bid
           /\ UNCHANGED <<request, bid, source>>

\* Permitting the earlier offer on the same request models a missing
\* latest-offer check. A superseded invitation remains closed separately.
Current(ref) == ref = bid \/ (~CheckFresh /\ ref = "first" /\ bid = "corrected")
Review == /\ draft # "none" /\ Current(draft)
          /\ source' = draft
          /\ draft' = "none"
          /\ fault' = IF draft = bid THEN "none" ELSE "stale"
          /\ UNCHANGED <<request, bid>>

UsePrice == /\ source # "none" /\ Current(source)
            /\ fault' = IF source = bid THEN "none" ELSE "stale"
            /\ UNCHANGED <<request, bid, draft, source>>

Replace == /\ request # "replacement"
           /\ request' = "replacement"
           /\ bid' = "none"
           /\ UNCHANGED <<draft, source, fault>>

Discard == /\ draft # "none"
           /\ draft' = "none"
           /\ UNCHANGED <<request, bid, source, fault>>
ReadHistory == UNCHANGED vars
Next == Submit \/ Prepare \/ Review \/ UsePrice \/ Replace \/ Discard \/ ReadHistory
ExactAssemblyOnly == fault = "none"
============================================================================
