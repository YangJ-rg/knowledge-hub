// The Mongo image runs this only on first initialization of an empty volume.
const database = process.env.MONGO_INITDB_DATABASE ?? "knowledge_hub";
const username = process.env.MONGO_APP_USER ?? "knowledge_hub_user";
const password = process.env.MONGO_APP_PASSWORD;
if (
  !/^[a-zA-Z0-9_-]{1,63}$/.test(database) ||
  /^(admin|config|local)$/i.test(database)
) {
  throw new Error("Invalid MongoDB application database");
}
if (!/\S/.test(username) || !password || !/\S/.test(password)) {
  throw new Error(
    "A MongoDB application username and MONGO_APP_PASSWORD are required",
  );
}
// Without a root account the official image can start without authentication.
if (
  !/\S/.test(process.env.MONGO_INITDB_ROOT_USERNAME || "") ||
  !/\S/.test(process.env.MONGO_INITDB_ROOT_PASSWORD || "")
) {
  throw new Error(
    "MongoDB root credentials are required for authenticated initialization",
  );
}
if (password === process.env.MONGO_INITDB_ROOT_PASSWORD) {
  throw new Error("Use separate MongoDB root and application passwords");
}

const application = db.getSiblingDB(database);
application.createUser({
  user: username,
  pwd: password,
  roles: [{ role: "readWrite", db: database }],
});

// 文档正文：_id(ObjectId) ↔ kh_document.content_id，documentId ↔ kh_document.id
application.createCollection("document_content");
application.document_content.createIndex({ documentId: 1 }, { unique: true });
application.document_content.createIndex({ deleted: 1 });
