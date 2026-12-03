import {
  type LayerId,
  type WorkspaceModeId,
} from '../../config/settings';

export interface StarterPromptCard {
  id: string;
  category?: string;
  title: string;
  description: string;
  prompt: string;
  targetLayer: LayerId;
  language?: 'en' | 'bn';
  enableWebSearch?: boolean;
  enableVisualizeDryRun?: boolean;
  openToolTab?: 'study_suite' | 'study_brain';
}

export const STARTER_PROMPTS: Record<WorkspaceModeId, readonly StarterPromptCard[]> = {
  auto: [
    {
      id: 'auto-1',
      category: 'Study & Exam Prep',
      title: 'Solve Exam PDF with Book Citations',
      description:
        'Attach Book/Slides PDFs for [Book, p. XX] citations, Mermaid diagrams, and step-by-step university derivations.',
      prompt:
        'Explain Virtual Memory Paging, multi-level page tables, and TLB Effective Access Time with a Mermaid address-translation diagram and a worked university exam calculation.',
      targetLayer: 'study',
    },
    {
      id: 'auto-2',
      category: 'Coding / CP Core',
      title: 'C++20 DP / Graph Visualizer',
      description:
        'Generate C++20 solutions with tight O(·) proofs and interactive step-by-step DP/Graph dry-run playback.',
      prompt:
        'Solve Shortest Path with Dijkstra in C++20 for a weighted directed graph, prove correctness & O((V+E) log V) complexity, and include an interactive dry-run visualization on a 5-node sample graph.',
      targetLayer: 'cse',
      enableVisualizeDryRun: true,
    },
    {
      id: 'auto-3',
      category: 'Software Dev',
      title: 'System Design & Full-Stack Debug',
      description:
        'Clean TypeScript/React/Node/SQL engineering, root-cause bug fixes, and Mermaid architecture diagrams.',
      prompt:
        'Diagnose a React + Node/TypeScript async race condition where out-of-order API responses overwrite fresher state, show a clean AbortController + idempotent API fix, and include a Mermaid sequence diagram.',
      targetLayer: 'cse',
    },
    {
      id: 'auto-4',
      category: 'Cybersecurity',
      title: 'Cybersecurity & Network Audit',
      description:
        'TCP/IP, TLS 1.3, cryptography, Linux internals, OWASP Top 10 auditing, and defensive hardening.',
      prompt:
        'Walk through the TLS 1.3 handshake with a Mermaid sequence diagram, then audit an Express/TypeScript REST API against OWASP Top 10 (Auth, Injection, SSRF, Rate Limiting) with concrete defensive fixes.',
      targetLayer: 'cse',
    },
    {
      id: 'auto-5',
      category: 'Research Mode',
      title: 'Deep Technical Research Synthesis',
      description:
        'Verified web-grounded architectural comparisons, RFC/paper synthesis, and structured trade-off tables.',
      prompt:
        'Synthesize an engineering comparison of B-Tree (PostgreSQL) vs LSM-Tree (RocksDB/Cassandra) storage engines with a structured trade-off table covering write amplification, read latency, compaction, and authoritative references.',
      targetLayer: 'study',
      enableWebSearch: true,
    },
    {
      id: 'auto-6',
      category: 'Exam Prep',
      title: 'Timed University Mock Exam',
      description:
        'Launch the timed university Mock Exam generator from your Study Suite for any course or practice a graded problem set.',
      prompt:
        'Generate a 5-question university CSE timed practice exam covering OS Deadlocks, DBMS Normalization (3NF/BCNF), TCP Congestion Control, and Pipeline Hazards with mark breakdown and model grading rubric.',
      targetLayer: 'study',
      openToolTab: 'study_suite',
    },
  ],
  cse: [
    {
      id: 'cse-1',
      category: 'Coding / CP Core',
      title: 'C++20 DP / Graph Visualizer',
      description:
        'Proof of correctness, 0-1 BFS vs Dijkstra complexity bounds, and interactive AlgoVisualizer dry-run.',
      prompt:
        'Given a weighted directed graph with edge weights in {0, 1} and 2e5 vertices, prove when to choose 0-1 BFS over Dijkstra, provide a clean C++20 solution, and include a step-by-step dry-run visualizer.',
      targetLayer: 'cse',
      enableVisualizeDryRun: true,
    },
    {
      id: 'cse-2',
      category: 'Software Dev',
      title: 'Debug Async Race & Idempotent API',
      description:
        'Fix stale closures with AbortController and design retry-safe TypeScript/Node POST endpoints.',
      prompt:
        'Review why concurrent React fetch requests overwrite fresher state, show an AbortController fix in TypeScript, and design an idempotent Node/Express POST endpoint with strict input validation.',
      targetLayer: 'cse',
    },
    {
      id: 'cse-3',
      category: 'Cybersecurity',
      title: 'OWASP Top 10 & TLS 1.3 Audit',
      description:
        'Defensive API security review, JWT/session hardening, CSRF/SSRF mitigations, and packet-level TLS.',
      prompt:
        'Perform a defensive security audit checklist for a Node/PostgreSQL backend covering OWASP Top 10 (BOLA, SQLi, SSRF, JWT validation, rate limiting) and explain TLS 1.3 forward secrecy.',
      targetLayer: 'cse',
    },
    {
      id: 'cse-4',
      category: 'System Design & SQL',
      title: 'Composite B-Tree Index & Query Plan',
      description:
        'Analyze PostgreSQL index selectivity, EXPLAIN ANALYZE bottlenecks, and write-path tradeoffs.',
      prompt:
        'Explain how to design a composite B-tree index in PostgreSQL for queries filtering by tenant_id, status, and ordering by created_at DESC, including EXPLAIN ANALYZE verification steps.',
      targetLayer: 'cse',
    },
  ],
  study: [
    {
      id: 'study-1',
      category: 'Study & Exam Prep',
      title: 'OS, Architecture & DBMS Derivations',
      description:
        'Worked exam solutions with Mermaid diagrams, Coffman deadlocks, B+ trees, and textbook rigor.',
      prompt:
        'Derive how a 5-stage RISC CPU pipeline handles RAW data hazards with forwarding vs stalling, include a Mermaid pipeline timing diagram, and solve a 10-mark exam CPI calculation.',
      targetLayer: 'study',
    },
    {
      id: 'study-2',
      category: 'Research Mode',
      title: 'Distributed Systems Trade-Off Matrix',
      description:
        'Side-by-side CAP vs PACELC & Raft vs Paxos engineering synthesis with verified citations.',
      prompt:
        'Compare CAP theorem, PACELC theorem, and Raft consensus with a structured trade-off table, real distributed database examples, and authoritative technical references.',
      targetLayer: 'study',
      enableWebSearch: true,
    },
    {
      id: 'study-3',
      category: 'Exam Prep',
      title: '7-Day DBMS & Networks Revision Plan',
      description:
        'High-yield active-recall schedule for Normalization, Isolation Levels, TCP/IP, and Subnetting.',
      prompt:
        'Build a focused 7-day university exam revision plan for Database Systems & Computer Networks covering BCNF, ACID isolation anomalies, CIDR subnetting, and TCP congestion control.',
      targetLayer: 'study',
    },
    {
      id: 'study-4',
      category: 'Bangla Study & Notes',
      title: 'বাংলায় কনসেপ্ট ও নোট সংক্ষেপণ',
      description:
        'Clear Bangla academic explanations across any subject with English technical terms and exam-ready formulas intact.',
      prompt:
        'কম্পিউটার নেটওয়ার্কে TCP congestion control (Slow Start, Congestion Avoidance, Fast Retransmit) এবং UDP-এর মূল পার্থক্য সহজ বাংলায় পয়েন্ট ও ডায়াগ্রাম আকারে বুঝিয়ে দাও।',
      targetLayer: 'study',
      language: 'bn',
    },
  ],
  wellness: [
    {
      id: 'wellness-1',
      title: 'Structured cognitive-load check',
      description: 'Separate urgent commitments from background mental fatigue.',
      prompt:
        'Guide me through a brief cognitive-load check-in so I can separate what needs action today from what can safely wait.',
      targetLayer: 'wellness',
    },
    {
      id: 'wellness-2',
      title: 'Reframe exam or code burnout',
      description: 'Use evidence-informed CBT questioning to untangle perfectionism.',
      prompt:
        'I feel stuck in all-or-nothing thinking after missing a study milestone. Help me reframe the setback constructively.',
      targetLayer: 'wellness',
    },
    {
      id: 'wellness-3',
      title: 'Sustainable focus & recovery',
      description: 'Design practical work-rest intervals without late-night exhaustion.',
      prompt:
        'Help me build a sustainable evening wind-down and deep-work routine that protects sleep during intense project weeks.',
      targetLayer: 'wellness',
    },
    {
      id: 'wellness-4',
      title: 'মানসিক চাপ কমানোর অনুশীলন',
      description: 'Calm, structured grounding steps in clear Bangla.',
      prompt:
        'পড়াশোনা ও কাজের চাপে মন অস্থির লাগছে। ধাপে ধাপে একটি সংক্ষিপ্ত গ্রাউন্ডিং অনুশীলন ও বাস্তবসম্মত রুটিন সাজিয়ে দাও।',
      targetLayer: 'wellness',
      language: 'bn',
    },
  ],
} as const;
