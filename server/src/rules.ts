// The three ways a tool changes the notes rules. None writes CONVENTIONS.md to the main branch: each
// opens a pull request for it (review.ts). A change that also touches a template splits, so the
// template is on main and working straight away while its line in the rules waits for the owner.

import { names } from "./names";
import type { Repo } from "./github";
import { CONVENTIONS, UserError, addFieldToTemplate, addFolderToConventions, addStatusToConventions, type FieldSpec, type FolderSchema } from "./notes";
import { reviewReply } from "./review";

/** edit_note on the rules file: the whole new text, checked against the version Claude read. */
export async function proposeRules(repo: Repo, text: string, what: string, version: string): Promise<string> {
	const review = await repo.openReview(CONVENTIONS, text, `Edit ${CONVENTIONS}: ${what}`, version);
	return `Proposed the change to ${CONVENTIONS}: ${what}. ${reviewReply(CONVENTIONS, review)} Its version is still ${version}.`;
}

// The rules half of a split change. The template is already on main by now, so a pull request that
// can't be opened is reported in the reply and never turns the result into an error. `add` gets
// the rules as they are when the branch is cut, not as they were when the template was committed,
// so an edit that reached main in between stays in.
async function rulesHalf(repo: Repo, add: (rules: string) => string, what: string, subject: string): Promise<string> {
	try {
		return `${subject} isn't there yet. ${reviewReply(CONVENTIONS, await repo.openReview(CONVENTIONS, add, what))}`;
	} catch (e) {
		if (!(e instanceof UserError)) console.error("Opening the pull request failed", e);
		return `${subject} wasn't added: ${e instanceof Error ? e.message : String(e)} Tell ${names.owner}, since the rules don't mention it yet.`;
	}
}

/** define_note_type: the template goes to main, and the folder's row in the rules to a pull request. */
export async function addNoteType(
	repo: Repo,
	type: { folder: string; type: string; description: string; template: string; status?: string[] },
): Promise<string> {
	const { folder, template } = type;
	await repo.commit(`Add note type ${type.type} (${folder}/)`, (current) => {
		if (current.has(`_templates/${folder}.md`)) throw new UserError(`The ${folder}/ folder already exists.`);
		return [{ path: `_templates/${folder}.md`, content: template }];
	});
	const row = await rulesHalf(
		repo,
		(rules) => addFolderToConventions(rules, folder, type.type, type.description, type.status),
		`Add the ${folder}/ folder (type ${type.type}) to ${CONVENTIONS}`,
		`Its row in ${CONVENTIONS}`,
	);
	return `Created the ${folder}/ folder (type ${type.type}). Notes can go there straight away. ${row}\nTemplate:\n${template}`;
}

/** add_field: the template goes to main, and a new list of status values in the rules to a pull request. */
export async function addField(repo: Repo, spec: FolderSchema, field: FieldSpec & { folder: string }): Promise<string> {
	const path = `_templates/${field.folder}.md`;
	// Only a list of status values has a line in the rules, and only when there's a rules file.
	const options = field.name === "status" && field.options?.length ? field.options : null;
	let hasRules = false;
	await repo.commit(`Add field ${field.name} to ${field.folder}/`, async (current) => {
		hasRules = current.has(CONVENTIONS);
		return [{ path, content: addFieldToTemplate(await repo.blob(current.get(path)!), spec, field) }];
	});
	const held =
		!options || !hasRules ? "" : ` ${await rulesHalf(repo, (rules) => addStatusToConventions(rules, spec.type, options), `Add the ${spec.type} status values to ${CONVENTIONS}`, `The list of status values in ${CONVENTIONS}`)}`;
	return `Added "${field.name}" to ${field.folder}/ notes.${held}`;
}
