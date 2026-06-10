const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const TEST_DB_PATH = path.join(__dirname, "test-quiz.db");

const removeTestDb = () => {
  for (const suffix of ["", "-shm", "-wal"]) {
    fs.rmSync(`${TEST_DB_PATH}${suffix}`, { force: true });
  }
};

process.env.DB_PATH = TEST_DB_PATH;
process.env.NODE_ENV = "test";

removeTestDb();

const { getConnection, closeConnection } = require("../src/database/connection");
const { initializeDatabase } = require("../src/database/schema");
const app = require("../src/app");

const seedSampleData = () => {
  const db = getConnection();
  const insertQuestion = db.prepare(
    "INSERT INTO questions (question_text, category, difficulty) VALUES (?, ?, ?)"
  );
  const insertOption = db.prepare(
    "INSERT INTO options (question_id, option_text, is_correct) VALUES (?, ?, ?)"
  );

  const samples = [
    {
      text: "What does HTML stand for?",
      category: "web",
      difficulty: "easy",
      options: [
        ["Hyper Text Markup Language", 1],
        ["High Tech Modern Language", 0],
        ["Home Tool Markup Language", 0],
      ],
    },
    {
      text: "Which keyword declares a constant in JavaScript?",
      category: "javascript",
      difficulty: "easy",
      options: [
        ["const", 1],
        ["var", 0],
        ["let", 0],
      ],
    },
    {
      text: "What is the time complexity of binary search?",
      category: "computer-science",
      difficulty: "medium",
      options: [
        ["O(log n)", 1],
        ["O(n)", 0],
        ["O(1)", 0],
      ],
    },
  ];

  db.transaction(() => {
    for (const sample of samples) {
      const { lastInsertRowid } = insertQuestion.run(sample.text, sample.category, sample.difficulty);
      for (const [optionText, isCorrect] of sample.options) {
        insertOption.run(lastInsertRowid, optionText, isCorrect);
      }
    }
  })();
};

let server;
let baseUrl;

const request = (method, route, body) =>
  fetch(`${baseUrl}${route}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

test.before(async () => {
  initializeDatabase();
  seedSampleData();

  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeConnection();
  removeTestDb();
});

test("GET /api/health returns healthy status", async () => {
  const res = await request("GET", "/api/health");
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.status, "healthy");
});

test("GET /api/questions returns paginated list", async () => {
  const res = await request("GET", "/api/questions");
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.success, true);
  assert.ok(Array.isArray(json.data));
  assert.equal(json.pagination.page, 1);
  assert.equal(json.pagination.limit, 20);
});

test("GET /api/questions clamps oversized limit to 100", async () => {
  const res = await request("GET", "/api/questions?limit=99999");
  const json = await res.json();
  assert.equal(json.pagination.limit, 100);
});

test("GET /api/questions falls back to defaults for invalid pagination", async () => {
  const res = await request("GET", "/api/questions?limit=-5&page=abc");
  const json = await res.json();
  assert.equal(json.pagination.limit, 20);
  assert.equal(json.pagination.page, 1);
});

test("GET /api/questions/search requires a query", async () => {
  const res = await request("GET", "/api/questions/search");
  assert.equal(res.status, 400);
});

test("GET /api/questions/search finds matching questions", async () => {
  const res = await request("GET", "/api/questions/search?q=HTML");
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.ok(json.data.length >= 1);
});

test("POST /api/questions creates a question and preserves angle brackets", async () => {
  const res = await request("POST", "/api/questions", {
    questionText: "Is 5 > 3 a true statement?",
    category: "general",
    difficulty: "easy",
    options: [
      { optionText: "Yes", isCorrect: true },
      { optionText: "No", isCorrect: false },
    ],
  });
  const json = await res.json();
  assert.equal(res.status, 201);
  assert.match(json.data.questionText, />/);
});

test("POST /api/questions rejects invalid payload", async () => {
  const res = await request("POST", "/api/questions", {
    questionText: "Too few options?",
    options: [{ optionText: "Only one", isCorrect: true }],
  });
  assert.equal(res.status, 400);
});

test("full quiz flow: start, answer, score", async () => {
  const startRes = await request("POST", "/api/quizzes", { totalQuestions: 2 });
  const startJson = await startRes.json();
  assert.equal(startRes.status, 201);
  const { quizId, question, totalQuestions } = startJson.data;
  assert.equal(totalQuestions, 2);
  assert.ok(question.options.length >= 2);

  let current = question;
  for (let i = 0; i < totalQuestions; i++) {
    const answerRes = await request("POST", `/api/quizzes/${quizId}/answer`, {
      optionId: current.options[0].id,
    });
    const answerJson = await answerRes.json();
    assert.equal(answerRes.status, 200);
    current = answerJson.data.nextQuestion;
  }

  const scoreRes = await request("GET", `/api/quizzes/${quizId}/score`);
  const scoreJson = await scoreRes.json();
  assert.equal(scoreRes.status, 200);
  assert.equal(scoreJson.data.status, "completed");
  assert.equal(scoreJson.data.results.length, 2);
  assert.equal(typeof scoreJson.data.results[0].answered, "boolean");
});

test("GET unknown route returns 404", async () => {
  const res = await request("GET", "/api/does-not-exist");
  assert.equal(res.status, 404);
});

test("GET /api/statistics returns aggregated data", async () => {
  const res = await request("GET", "/api/statistics");
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.ok(json.data.questions.total >= 3);
});
