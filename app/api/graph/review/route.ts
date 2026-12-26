import { graphReviewRequest } from "@/src/server";

export async function GET(request: Request) {
	return graphReviewRequest(request);
}

export async function POST(request: Request) {
	return graphReviewRequest(request);
}
